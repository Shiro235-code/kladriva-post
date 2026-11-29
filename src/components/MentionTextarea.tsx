"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { sb } from "@/lib/supabase";
import { findMentionAtCaret } from "@/lib/mentions.mjs";
import { Avatar } from "./ui";

const PAGE_SIZE = 8;
const CACHE_TTL = 30_000;

export type MentionProfile = {
  id: string;
  username: string;
  full_name: string;
  avatar_url: string | null;
};

type MentionContext = { groupId?: string | null; conversationId?: string | null };
type CacheEntry = { items: MentionProfile[]; cachedAt: number };
const suggestionCache = new Map<string, CacheEntry>();

function cacheKey(query: string, context: MentionContext, offset: number) {
  return JSON.stringify([query, context.groupId || null, context.conversationId || null, offset]);
}

function cachedSuggestions(key: string) {
  const entry = suggestionCache.get(key);
  return entry && Date.now() - entry.cachedAt < CACHE_TTL ? entry.items : null;
}

async function fetchSuggestions(query: string, context: MentionContext, offset: number) {
  const { data, error } = await sb().rpc("search_mentions", {
    p_query: query,
    p_limit: PAGE_SIZE,
    p_offset: offset,
    p_group_id: context.groupId || null,
    p_conversation_id: context.conversationId || null,
  });
  if (error) throw error;
  const items = (data || []) as MentionProfile[];
  const key = cacheKey(query, context, offset);
  suggestionCache.set(key, { items, cachedAt: Date.now() });
  if (suggestionCache.size > 80) suggestionCache.delete(suggestionCache.keys().next().value!);
  return items;
}

type Props = {
  value: string;
  onChange: (value: string) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  onPaste?: (event: React.ClipboardEvent<HTMLTextAreaElement>) => void;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  placeholder?: string;
  maxLength?: number;
  rows?: number;
  className?: string;
  wrapperClassName?: string;
  ariaLabel: string;
  groupId?: string | null;
  conversationId?: string | null;
};

export function MentionTextarea({
  value,
  onChange,
  onKeyDown,
  onPaste,
  textareaRef,
  placeholder,
  maxLength,
  rows = 1,
  className,
  wrapperClassName,
  ariaLabel,
  groupId,
  conversationId,
}: Props) {
  const internalRef = useRef<HTMLTextAreaElement>(null);
  const ref = textareaRef || internalRef;
  const rootRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [suggestions, setSuggestions] = useState<MentionProfile[]>([]);
  const [active, setActive] = useState<{ atIndex: number; query: string; endIndex: number } | null>(null);
  const [selected, setSelected] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState(false);
  const request = useRef(0);
  const loadingMoreRef = useRef(false);

  useEffect(() => {
    const ticket = ++request.current;
    if (!active) {
      setSuggestions([]);
      setError(false);
      setLoading(false);
      setLoadingMore(false);
      setHasMore(false);
      loadingMoreRef.current = false;
      return;
    }
    const key = cacheKey(active.query, { groupId, conversationId }, 0);
    const cached = cachedSuggestions(key);
    setSuggestions(cached || []);
    setHasMore(!!cached && cached.length === PAGE_SIZE);
    setLoading(!cached);
    setError(false);
    setLoadingMore(false);
    loadingMoreRef.current = false;
    setSelected(0);
    if (cached) return;
    void fetchSuggestions(active.query, { groupId, conversationId }, 0).then((items) => {
      if (ticket !== request.current) return;
      setSuggestions(items);
      setHasMore(items.length === PAGE_SIZE);
    }).catch(() => {
      if (ticket === request.current) {
        setSuggestions([]);
        setError(true);
      }
    }).finally(() => {
      if (ticket === request.current) setLoading(false);
    });
  }, [active, groupId, conversationId]);

  const prefetch = () => {
    const key = cacheKey("", { groupId, conversationId }, 0);
    if (cachedSuggestions(key)) return;
    void fetchSuggestions("", { groupId, conversationId }, 0).catch(() => {});
  };

  const updateActive = () => {
    const el = ref.current;
    if (!el) return;
    const next = findMentionAtCaret(el.value, el.selectionStart);
    setActive((current) =>
      current?.atIndex === next?.atIndex && current?.query === next?.query && current?.endIndex === next?.endIndex
        ? current
        : next
    );
  };

  const loadMore = async () => {
    if (!active || !hasMore || loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    const ticket = request.current;
    try {
      const items = await fetchSuggestions(active.query, { groupId, conversationId }, suggestions.length);
      if (ticket !== request.current) return;
      setSuggestions((current) => {
        const known = new Set(current.map((item) => item.id));
        return [...current, ...items.filter((item) => !known.has(item.id))];
      });
      setHasMore(items.length === PAGE_SIZE);
    } catch {
      if (ticket === request.current) setError(true);
    } finally {
      loadingMoreRef.current = false;
      if (ticket === request.current) setLoadingMore(false);
    }
  };

  const handleSuggestionScroll = (event: React.UIEvent<HTMLDivElement>) => {
    const element = event.currentTarget;
    if (element.scrollHeight - element.scrollTop - element.clientHeight < 48) void loadMore();
  };

  const choose = (profile: MentionProfile) => {
    const el = ref.current;
    if (!el || !active) return;
    const before = value.slice(0, active.atIndex);
    const after = value.slice(active.endIndex);
    const insertion = `@${profile.username} `;
    const next = before + insertion + after;
    onChange(next);
    setActive(null);
    setSuggestions([]);
    requestAnimationFrame(() => {
      el.focus();
      const caret = before.length + insertion.length;
      el.selectionStart = el.selectionEnd = caret;
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (active && suggestions.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setSelected((current) => event.key === "ArrowDown"
        ? (current + 1) % suggestions.length
        : (current - 1 + suggestions.length) % suggestions.length);
      return;
    }
    if (active && event.key === "Enter" && !event.shiftKey && suggestions.length) {
      event.preventDefault();
      choose(suggestions[selected]);
      return;
    }
    if (active && event.key === "Enter" && !event.shiftKey && loading) {
      event.preventDefault();
      return;
    }
    if (active && event.key === "Escape") {
      event.preventDefault();
      setActive(null);
      setSuggestions([]);
      return;
    }
    onKeyDown?.(event);
  };

  return (
    <div ref={rootRef} className={wrapperClassName || "relative flex-1 min-w-0"}>
      <textarea
        ref={ref}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
          const next = findMentionAtCaret(event.currentTarget.value, event.currentTarget.selectionStart);
          setActive(next);
        }}
        onFocus={prefetch}
        onBlur={(event) => {
          if (!rootRef.current?.contains(event.relatedTarget as Node | null)) {
            setTimeout(() => {
              if (!rootRef.current?.contains(document.activeElement)) setActive(null);
            }, 0);
          }
        }}
        onClick={updateActive}
        onKeyUp={updateActive}
        onKeyDown={handleKeyDown}
        onPaste={onPaste}
        placeholder={placeholder}
        maxLength={maxLength}
        rows={rows}
        aria-label={ariaLabel}
        role="combobox"
        aria-expanded={!!active}
        aria-controls={active ? listId : undefined}
        aria-autocomplete="list"
        className={className}
      />
      {active && (
        <div
          id={listId}
          role="listbox"
          onScroll={handleSuggestionScroll}
          className="absolute z-[75] left-0 bottom-full mb-2 w-[min(360px,calc(100vw-24px))] max-h-[min(18rem,50vh)] overflow-y-auto overscroll-contain rounded-2xl border border-line bg-surface p-1.5 shadow-[var(--shadow-pop)] picker-in"
        >
          {loading ? (
            <p className="px-3 py-3 text-sm text-muted">Recherche des apprenants…</p>
          ) : error ? (
            <p role="alert" className="px-3 py-3 text-sm text-coral">Recherche indisponible. Réessaie.</p>
          ) : suggestions.length === 0 ? (
            <p className="px-3 py-3 text-sm text-muted">Aucun apprenant trouvé.</p>
          ) : suggestions.map((profile, index) => (
            <button
              key={profile.id}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={index === selected}
              onPointerDown={(event) => event.preventDefault()}
              onMouseEnter={() => setSelected(index)}
              onClick={() => choose(profile)}
              className={`w-full min-h-14 flex items-center gap-3 rounded-xl px-2.5 text-left transition ${index === selected ? "bg-cobalt-soft" : "hover:bg-surface-2"}`}
            >
              <Avatar profile={profile} size={38} />
              <span className="min-w-0">
                <span className="block truncate text-sm font-bold text-ink">{profile.full_name?.trim() || profile.username}</span>
                <span className="block truncate text-xs text-muted">@{profile.username}</span>
              </span>
            </button>
          ))}
          {loadingMore && <p className="px-3 py-2 text-xs text-muted">Chargement…</p>}
        </div>
      )}
    </div>
  );
}
