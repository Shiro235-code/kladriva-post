"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { CheckCircle2, AlertCircle, Info, X, MessageCircle, Users, AtSign } from "lucide-react";
import { useRouter } from "next/navigation";
import { AuthProvider, useAuth } from "./AuthProvider";
import { sb } from "@/lib/supabase";
import { coalesceNotificationRows, isMessageConversationVisible, isMessageNotification, isRealtimeAlertNotification, notificationHref } from "@/lib/message-notifications.mjs";
import { Avatar } from "./ui";
import { displayName } from "@/lib/utils";
import type { Profile } from "@/lib/types";

type MessageNotice = { id: string; type: "message" | "group_message" | "mention"; data: Record<string, unknown> | null; actor: Profile | null; relatedIds: string[] };
type NotificationRow = { id: string; type: MessageNotice["type"]; data: Record<string, unknown> | null; actor_id: string | null };

/* ---------------- Thème ---------------- */
type Theme = "light" | "dark";
const ThemeCtx = createContext<{ theme: Theme; toggle: () => void }>({ theme: "light", toggle: () => {} });
export const useTheme = () => useContext(ThemeCtx);

function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setTheme] = useState<Theme>("light");
  useEffect(() => {
    setTheme((document.documentElement.dataset.theme as Theme) || "light");
  }, []);
  const toggle = useCallback(() => {
    setTheme((t) => {
      const next = t === "dark" ? "light" : "dark";
      document.documentElement.dataset.theme = next;
      try {
        localStorage.setItem("kp-theme", next);
      } catch {}
      return next;
    });
  }, []);
  return <ThemeCtx.Provider value={{ theme, toggle }}>{children}</ThemeCtx.Provider>;
}

/* ---------------- Toasts ---------------- */
type Toast = { id: number; text: string; tone: "ok" | "error" | "info" };
const ToastCtx = createContext<(text: string, tone?: Toast["tone"]) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const seq = useRef(0);
  const push = useCallback((text: string, tone: Toast["tone"] = "ok") => {
    const id = ++seq.current;
    setItems((it) => [...it.slice(-2), { id, text, tone }]);
    setTimeout(() => setItems((it) => it.filter((t) => t.id !== id)), 3200);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="fixed z-[80] bottom-24 lg:bottom-6 left-1/2 -translate-x-1/2 flex flex-col items-center gap-2 pointer-events-none" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className="toast-in pointer-events-auto flex items-center gap-2.5 bg-ink text-surface pl-3.5 pr-4 py-2.5 rounded-2xl shadow-[var(--shadow-pop)] text-sm font-medium">
            {t.tone === "ok" ? <CheckCircle2 size={17} className="text-mint" /> : t.tone === "error" ? <AlertCircle size={17} className="text-coral" /> : <Info size={17} />}
            {t.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

function ServiceWorkerRegistration() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    void navigator.serviceWorker.register("/sw.js").catch(() => {
      // Le flux Realtime reste disponible même sans support du Service Worker.
    });
  }, []);
  return null;
}

/* ---------------- Activité : badges non lus ---------------- */
type Activity = { unreadNotifs: number; unreadMessages: number; refresh: () => void; online: Set<string>; messageSound: boolean; setMessageSound: (enabled: boolean) => void; mentionSound: boolean; setMentionSound: (enabled: boolean) => void };
const ActivityCtx = createContext<Activity>({ unreadNotifs: 0, unreadMessages: 0, refresh: () => {}, online: new Set(), messageSound: false, setMessageSound: () => {}, mentionSound: false, setMentionSound: () => {} });
export const useActivity = () => useContext(ActivityCtx);

function playMessageTone() {
  try {
    const context = new window.AudioContext();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = 740;
    gain.gain.setValueAtTime(0.0001, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.045, context.currentTime + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.14);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.15);
    oscillator.onended = () => { void context.close(); };
  } catch { /* Le navigateur peut bloquer l'audio avant une interaction utilisateur. */ }
}

function MessageNoticeBanner({ notice, onDismiss, onOpen }: { notice: MessageNotice; onDismiss: () => void; onOpen: () => void }) {
  const isGroup = notice.type === "group_message";
  const isMention = notice.type === "mention";
  const context = isMention
    ? notice.data?.message_id
      ? notice.data?.conversation_id ? "T’a mentionné dans une conversation privée." : "T’a mentionné dans un groupe."
      : notice.data?.comment_id ? "T’a mentionné dans un commentaire." : "T’a mentionné dans une publication."
    : isGroup ? "A écrit dans une discussion de groupe." : "T’a envoyé un message privé.";
  return (
    <div role="status" aria-live="polite" className="fixed z-[75] top-[calc(4rem+env(safe-area-inset-top))] right-3 sm:right-5 w-[min(390px,calc(100vw-24px))] panel p-3.5 sm:p-4 shadow-[var(--shadow-pop)] sheet-in">
      <div className="flex items-start gap-3">
        <span className="relative shrink-0">
          <Avatar profile={notice.actor} size={42} />
          <span className="absolute -bottom-1 -right-1 w-6 h-6 rounded-full bg-surface border border-line text-cobalt grid place-items-center">{isMention ? <AtSign size={13} /> : isGroup ? <Users size={13} /> : <MessageCircle size={13} />}</span>
        </span>
        <div className="min-w-0 flex-1 pt-0.5">
          <p className="font-semibold leading-tight">{displayName(notice.actor)}</p>
          <p className="text-sm text-muted mt-1">{context}</p>
          <button onClick={onOpen} className="mt-2 min-h-10 px-3 rounded-full bg-cobalt text-white text-sm font-semibold hover:brightness-105 focus-visible:ring-2 focus-visible:ring-cobalt">Ouvrir</button>
        </div>
        <button onClick={onDismiss} className="icon-btn -mr-1 -mt-1" aria-label="Fermer la notification"><X size={18} /></button>
      </div>
    </div>
  );
}

function ActivityProvider({ children }: { children: React.ReactNode }) {
  const { session } = useAuth();
  const uid = session?.user.id;
  const [unreadNotifs, setN] = useState(0);
  const [unreadMessages, setM] = useState(0);
  const [online, setOnline] = useState<Set<string>>(new Set());
  const [messageSound, setMessageSoundState] = useState(false);
  const [mentionSound, setMentionSoundState] = useState(false);
  const [messageNotice, setMessageNotice] = useState<MessageNotice | null>(null);
  const messageNoticeRef = useRef<MessageNotice | null>(null);
  const seenNoticeIds = useRef(new Set<string>());
  const pendingNotices = useRef(new Map<string, NotificationRow>());
  const pendingNoticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const soundRef = useRef(false);
  const mentionSoundRef = useRef(false);
  const router = useRouter();

  const setMessageSound = useCallback((enabled: boolean) => {
    setMessageSoundState(enabled);
    soundRef.current = enabled;
    if (uid) {
      try { localStorage.setItem(`kp-message-sound:${uid}`, enabled ? "on" : "off"); } catch {}
    }
    if (enabled) playMessageTone();
  }, [uid]);

  const setMentionSound = useCallback((enabled: boolean) => {
    setMentionSoundState(enabled);
    mentionSoundRef.current = enabled;
    if (uid) {
      try { localStorage.setItem(`kp-mention-sound:${uid}`, enabled ? "on" : "off"); } catch {}
    }
    if (enabled) playMessageTone();
  }, [uid]);

  useEffect(() => {
    setMessageNotice(null);
    messageNoticeRef.current = null;
    seenNoticeIds.current.clear();
    pendingNotices.current.clear();
    if (pendingNoticeTimer.current) clearTimeout(pendingNoticeTimer.current);
    pendingNoticeTimer.current = null;
    let enabled = false;
    let mentionsEnabled = false;
    if (uid) {
      try {
        enabled = localStorage.getItem(`kp-message-sound:${uid}`) === "on";
        mentionsEnabled = localStorage.getItem(`kp-mention-sound:${uid}`) === "on";
      } catch {}
    }
    setMessageSoundState(enabled);
    soundRef.current = enabled;
    setMentionSoundState(mentionsEnabled);
    mentionSoundRef.current = mentionsEnabled;
  }, [uid]);

  const claimCrossTabAlert = useCallback(async (id: string) => {
    const claim = () => {
      try {
        const key = `kp-alert-seen:${uid}`;
        const parsed = JSON.parse(localStorage.getItem(key) || "{}") as Record<string, number>;
        const now = Date.now();
        if (parsed[id] && now - parsed[id] < 60_000) return false;
        const recent = Object.fromEntries(Object.entries(parsed).filter(([, timestamp]) => now - timestamp < 60_000));
        recent[id] = now;
        const bounded = Object.fromEntries(Object.entries(recent).sort((a, b) => b[1] - a[1]).slice(0, 200));
        localStorage.setItem(key, JSON.stringify(bounded));
      } catch {
        return document.visibilityState === "visible";
      }
      return true;
    };
    if ("locks" in navigator) {
      try {
        return await navigator.locks.request(`kladriva-alert:${uid}:${id}`, { ifAvailable: true }, (lock) => !!lock && claim());
      } catch {
        return claim();
      }
    }
    return claim();
  }, [uid]);

  // Présence : qui est en ligne en ce moment
  useEffect(() => {
    if (!uid) return;
    const ch = sb().channel("presence:online", { config: { presence: { key: uid } } });
    ch.on("presence", { event: "sync" }, () => setOnline(new Set(Object.keys(ch.presenceState()))))
      .subscribe(async (status) => {
        if (status === "SUBSCRIBED") await ch.track({ at: Date.now() });
      });
    return () => {
      sb().removeChannel(ch);
    };
  }, [uid]);

  const refresh = useCallback(async () => {
    if (!uid) {
      setN(0);
      setM(0);
      return;
    }
    const [{ count }, { data }, { data: gdata }] = await Promise.all([
      sb().from("notifications").select("id", { count: "exact", head: true }).eq("user_id", uid).eq("read", false),
      sb().from("conversation_members").select("last_read_at, conversation:conversations(last_message_at)").eq("user_id", uid),
      sb().from("group_members").select("last_read_at, group:groups(last_message_at)").eq("user_id", uid),
    ]);
    setN(count ?? 0);
    const rows = (data || []) as unknown as { last_read_at: string; conversation: { last_message_at: string } | null }[];
    const grows = (gdata || []) as unknown as { last_read_at: string; group: { last_message_at: string | null } | null }[];
    setM(
      rows.filter((r) => r.conversation && new Date(r.conversation.last_message_at) > new Date(r.last_read_at)).length +
        grows.filter((r) => r.group?.last_message_at && new Date(r.group.last_message_at) > new Date(r.last_read_at)).length,
    );
  }, [uid]);

  const flushRealtimeAlerts = useCallback(async () => {
    const batch = [...pendingNotices.current.values()];
    pendingNotices.current.clear();
    pendingNoticeTimer.current = null;
    if (!batch.length || !uid) return;

    const selected = coalesceNotificationRows(batch);
    const visibleRows = batch.filter((row) =>
      isMessageConversationVisible(row.type, row.data, window.location.pathname, window.location.search, document.visibilityState)
    );
    if (visibleRows.length) {
      const { error } = await sb().from("notifications").update({ read: true })
        .eq("user_id", uid).in("id", visibleRows.map((row) => row.id));
      if (error) console.error("Could not mark visible notifications as read.", error);
      void refresh();
    }
    if (document.visibilityState !== "visible") return;
    const hiddenRows = selected.filter((row) =>
      !isMessageConversationVisible(row.type, row.data, window.location.pathname, window.location.search, document.visibilityState)
    );
    const claimable = [];
    for (const row of hiddenRows) {
        const messageId = typeof row.data?.message_id === "string" ? row.data.message_id : null;
        if (await claimCrossTabAlert(messageId || row.id)) claimable.push(row);
    }
    if (!claimable.length) return;
    const notice = claimable.at(-1)!;
    const messageId = typeof notice.data?.message_id === "string" ? notice.data.message_id : null;
    const relatedIds = messageId
      ? batch.filter((row) => row.data?.message_id === messageId).map((row) => row.id)
      : [notice.id];
    const { data: actor, error } = notice.actor_id
      ? await sb().from("profiles").select("*").eq("id", notice.actor_id).maybeSingle()
      : { data: null, error: null };
    if (error) console.error("Could not load notification author.", error);
    const nextNotice: MessageNotice = { ...notice, actor: actor as Profile | null, relatedIds };
    messageNoticeRef.current = nextNotice;
    setMessageNotice(nextNotice);
    if ((notice.type === "mention" && mentionSoundRef.current) || (isMessageNotification(notice.type) && soundRef.current)) {
      playMessageTone();
    }
  }, [uid, refresh, claimCrossTabAlert]);

  useEffect(() => {
    if (!uid) return;
    const notificationId = new URLSearchParams(window.location.search).get("notification");
    if (!notificationId) return;
    void sb().from("notifications").update({ read: true })
      .eq("id", notificationId).eq("user_id", uid)
      .then(({ error }) => {
        if (error) console.error("Could not mark the opened push notification as read.", error);
        else void refresh();
      });
  }, [uid, refresh]);

  useEffect(() => {
    refresh();
    if (!uid) return;
    const ch = sb()
      .channel(`activity-${uid}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "notifications", filter: `user_id=eq.${uid}` }, (payload) => {
        void refresh();
        if (payload.eventType === "UPDATE") {
          const updated = payload.new as { id?: string; read?: boolean };
          if (updated.read && updated.id && messageNoticeRef.current?.relatedIds.includes(updated.id)) {
            messageNoticeRef.current = null;
            setMessageNotice(null);
          }
          return;
        }
        if (payload.eventType !== "INSERT") return;
        const row = payload.new as Partial<NotificationRow>;
        if (!row.id || !row.type || !isRealtimeAlertNotification(row.type) || seenNoticeIds.current.has(row.id)) return;
        const type = row.type;
        const data = row.data || null;
        const href = notificationHref(type, data);
        if (!href) return;
        if (seenNoticeIds.current.size >= 300) {
          const oldest = seenNoticeIds.current.values().next().value;
          if (oldest) seenNoticeIds.current.delete(oldest);
        }
        seenNoticeIds.current.add(row.id);
        pendingNotices.current.set(row.id, { id: row.id, type, data, actor_id: row.actor_id || null });
        if (!pendingNoticeTimer.current) pendingNoticeTimer.current = setTimeout(() => { void flushRealtimeAlerts(); }, 180);
      })
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages" }, refresh)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "group_messages" }, refresh)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "conversation_members", filter: `user_id=eq.${uid}` }, refresh)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "group_members", filter: `user_id=eq.${uid}` }, refresh)
      .subscribe();
    const onFocus = () => refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      sb().removeChannel(ch);
      window.removeEventListener("focus", onFocus);
    };
  }, [uid, refresh, flushRealtimeAlerts]);

  const openNotice = useCallback(() => {
    if (!messageNotice || !uid) return;
    const href = notificationHref(messageNotice.type, messageNotice.data);
    void sb().from("notifications").update({ read: true }).eq("user_id", uid).in("id", messageNotice.relatedIds).then(() => refresh());
    messageNoticeRef.current = null;
    setMessageNotice(null);
    if (href) router.push(href);
  }, [messageNotice, uid, refresh, router]);

  return <ActivityCtx.Provider value={{ unreadNotifs, unreadMessages, refresh, online, messageSound, setMessageSound, mentionSound, setMentionSound }}>
    {children}
    {messageNotice && <MessageNoticeBanner notice={messageNotice} onDismiss={() => setMessageNotice(null)} onOpen={openNotice} />}
  </ActivityCtx.Provider>;
}

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider>
      <ToastProvider>
        <AuthProvider>
          <ActivityProvider>{children}</ActivityProvider>
          <ServiceWorkerRegistration />
        </AuthProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}
