import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import webpush from "npm:web-push@3.6.7";

const allowed = new Set([
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "push.services.mozilla.com",
  "web.push.apple.com",
  "wns2-par02p.notify.windows.com",
]);
const MAX_AGE_MS = 15 * 60 * 1000;

type JsonRecord = Record<string, unknown>;
type NotificationRow = {
  id: string;
  user_id: string;
  actor_id: string | null;
  type: string;
  read: boolean;
  created_at: string;
  data: JsonRecord | null;
  post_id: string | null;
  comment_id: string | null;
  group_id: string | null;
};
type SubscriptionRow = {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth_key: string;
  private_messages: boolean;
  group_messages: boolean;
  mentions: boolean;
  show_preview: boolean;
  created_at: string;
};
type Delivery = {
  notification_id: string;
  subscription_id: string;
  lease_id: string;
  attempts: number;
};
type PushContent = { title: string; body: string; url: string; contentId: string };

function validEndpoint(raw: string) {
  try {
    const url = new URL(raw);
    return url.protocol === "https:"
      && !url.username
      && !url.password
      && !url.port
      && !url.hash
      && allowed.has(url.hostname);
  } catch {
    return false;
  }
}

function dataString(data: JsonRecord | null, key: string) {
  const value = data?.[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function displayActor(profile: { full_name: string | null; username: string } | null) {
  return profile?.full_name?.trim() || (profile?.username ? `@${profile.username}` : "Quelqu’un");
}

function preview(value: string) {
  return value.replace(/\s+/g, " ").trim().slice(0, 120);
}

function pushFailureStatus(cause: unknown) {
  if (!cause || typeof cause !== "object" || !("statusCode" in cause)) return null;
  const status = cause.statusCode;
  return typeof status === "number" ? status : null;
}

async function groupMembership(db: ReturnType<typeof createClient>, groupId: string, userId: string) {
  const { data, error } = await db.from("group_members").select("group_id")
    .eq("group_id", groupId).eq("user_id", userId).maybeSingle();
  if (error) throw new Error("Group access lookup failed.");
  return !!data;
}

async function conversationMembership(db: ReturnType<typeof createClient>, conversationId: string, userId: string) {
  const { data, error } = await db.from("conversation_members").select("conversation_id")
    .eq("conversation_id", conversationId).eq("user_id", userId).maybeSingle();
  if (error) throw new Error("Conversation access lookup failed.");
  return !!data;
}

async function postAccess(db: ReturnType<typeof createClient>, postId: string, userId: string) {
  const { data, error } = await db.from("posts").select("id,group_id,content")
    .eq("id", postId).maybeSingle();
  if (error) throw new Error("Post access lookup failed.");
  if (!data) return null;
  if (data.group_id && !(await groupMembership(db, data.group_id, userId))) return null;
  return data as { id: string; group_id: string | null; content: string };
}

async function mentionIsActive(db: ReturnType<typeof createClient>, notification: NotificationRow, userId: string) {
  const messageId = dataString(notification.data, "message_id");
  if (messageId && dataString(notification.data, "conversation_id")) {
    const { data, error } = await db.from("dm_message_mentions").select("message_id")
      .eq("message_id", messageId).eq("user_id", userId).eq("is_active", true).maybeSingle();
    if (error) throw new Error("Private mention lookup failed.");
    return !!data;
  }
  if (messageId && (dataString(notification.data, "group_id") || notification.group_id)) {
    const { data, error } = await db.from("group_message_mentions").select("message_id")
      .eq("message_id", messageId).eq("user_id", userId).eq("is_active", true).maybeSingle();
    if (error) throw new Error("Group mention lookup failed.");
    return !!data;
  }
  if (notification.comment_id) {
    const { data, error } = await db.from("comment_mentions").select("comment_id")
      .eq("comment_id", notification.comment_id).eq("user_id", userId).eq("is_active", true).maybeSingle();
    if (error) throw new Error("Comment mention lookup failed.");
    return !!data;
  }
  const postId = notification.post_id || dataString(notification.data, "post_id");
  if (postId) {
    const { data, error } = await db.from("post_mentions").select("post_id")
      .eq("post_id", postId).eq("user_id", userId).eq("is_active", true).maybeSingle();
    if (error) throw new Error("Post mention lookup failed.");
    return !!data;
  }
  return false;
}

async function notificationContent(db: ReturnType<typeof createClient>, notification: NotificationRow, userId: string) {
  const data = notification.data;
  const messageId = dataString(data, "message_id");
  const conversationId = dataString(data, "conversation_id");
  const groupId = dataString(data, "group_id") || notification.group_id;
  const postId = notification.post_id || dataString(data, "post_id");

  if (messageId && conversationId) {
    const { data: message, error } = await db.from("messages")
      .select("id,conversation_id,content,deleted_at")
      .eq("id", messageId).eq("conversation_id", conversationId).maybeSingle();
    if (error) throw new Error("Private message lookup failed.");
    if (!message || message.deleted_at || !(await conversationMembership(db, conversationId, userId))) return null;
    return {
      content: message.content as string,
      context: "une conversation privée",
      url: `/messages?c=${encodeURIComponent(conversationId)}&msg=${encodeURIComponent(messageId)}`,
      contentId: messageId,
    };
  }

  if (messageId && groupId) {
    const { data: message, error } = await db.from("group_messages")
      .select("id,group_id,content,deleted_at")
      .eq("id", messageId).eq("group_id", groupId).maybeSingle();
    if (error) throw new Error("Group message lookup failed.");
    if (!message || message.deleted_at || !(await groupMembership(db, groupId, userId))) return null;
    return {
      content: message.content as string,
      context: "un groupe",
      url: `/messages?g=${encodeURIComponent(groupId)}&msg=${encodeURIComponent(messageId)}`,
      contentId: messageId,
    };
  }

  if (notification.comment_id) {
    if (!postId) return null;
    const { data: comment, error } = await db.from("comments")
      .select("id,post_id,parent_id,content")
      .eq("id", notification.comment_id).eq("post_id", postId).maybeSingle();
    if (error) throw new Error("Comment access lookup failed.");
    if (!comment) return null;
    const post = await postAccess(db, comment.post_id as string, userId);
    if (!post) return null;
    return {
      content: comment.content as string,
      context: comment.parent_id ? "une réponse" : "un commentaire",
      url: `/p/${encodeURIComponent(post.id)}?comment=${encodeURIComponent(comment.id as string)}`,
      contentId: comment.id as string,
    };
  }

  if (postId) {
    const post = await postAccess(db, postId, userId);
    if (!post) return null;
    return {
      content: post.content,
      context: post.group_id ? "une publication de groupe" : "une publication",
      url: `/p/${encodeURIComponent(post.id)}?mention=1`,
      contentId: post.id,
    };
  }

  return null;
}

async function buildPushContent(
  db: ReturnType<typeof createClient>,
  notification: NotificationRow,
  subscription: SubscriptionRow,
) {
  if (notification.type === "mention") {
    if (!subscription.mentions || !notification.actor_id || notification.actor_id === notification.user_id) return null;
    const content = await notificationContent(db, notification, notification.user_id);
    if (!content || !(await mentionIsActive(db, notification, notification.user_id))) return null;
    const { data: actor, error } = await db.from("profiles").select("full_name,username")
      .eq("id", notification.actor_id).maybeSingle();
    if (error) throw new Error("Mention author lookup failed.");
    const actorName = displayActor(actor);
    return {
      title: actorName,
      body: subscription.show_preview && preview(content.content)
        ? preview(content.content)
        : `T’a mentionné dans ${content.context}.`,
      url: content.url,
      contentId: content.contentId,
    } satisfies PushContent;
  }

  if (notification.type !== "message" && notification.type !== "group_message") return null;
  if (notification.actor_id === subscription.user_id) return null;
  if (notification.type === "message" && !subscription.private_messages) return null;
  if (notification.type === "group_message" && !subscription.group_messages) return null;
  const content = await notificationContent(db, notification, notification.user_id);
  if (!content) return null;
  const { data: actor, error } = notification.actor_id
    ? await db.from("profiles").select("full_name,username").eq("id", notification.actor_id).maybeSingle()
    : { data: null, error: null };
  if (error) throw new Error("Message author lookup failed.");
  return {
    title: displayActor(actor),
    body: subscription.show_preview && preview(content.content)
      ? preview(content.content)
      : notification.type === "message" ? "T’a envoyé un message privé." : "A écrit dans un groupe.",
    url: content.url,
    contentId: content.contentId,
  } satisfies PushContent;
}

async function hasMentionPushForMessage(
  db: ReturnType<typeof createClient>,
  notification: NotificationRow,
  subscription: SubscriptionRow,
) {
  if (!subscription.mentions) return false;
  const messageId = dataString(notification.data, "message_id");
  if (!messageId) return false;
  const cutoff = new Date(Date.now() - MAX_AGE_MS).toISOString();
  const { data, error } = await db.from("notifications")
    .select("id,user_id,actor_id,type,read,created_at,data,post_id,comment_id,group_id")
    .eq("user_id", notification.user_id).eq("type", "mention")
    .gte("created_at", cutoff).lte("created_at", new Date().toISOString()).limit(30);
  if (error) throw new Error("Duplicate mention lookup failed.");
  for (const candidate of (data || []) as NotificationRow[]) {
    if (dataString(candidate.data, "message_id") !== messageId) continue;
    if (await buildPushContent(db, candidate, subscription)) return true;
  }
  return false;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  if (!key || !supabaseUrl) return new Response("Unavailable", { status: 503 });

  const token = req.headers.get("x-dispatch-token");
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return new Response("Unauthorized", { status: 401 });

  const options = { auth: { persistSession: false, autoRefreshToken: false } };
  const dbAuth = createClient(supabaseUrl, key, options);
  const { data: valid, error: authError } = await dbAuth.rpc("verify_push_dispatcher_token", { token });
  if (authError || valid !== true) return new Response("Unauthorized", { status: 401 });

  const publicKey = Deno.env.get("VAPID_PUBLIC_KEY");
  const privateKey = Deno.env.get("VAPID_PRIVATE_KEY");
  const subject = Deno.env.get("VAPID_SUBJECT");
  if (!publicKey || !privateKey || !subject) return new Response("Push configuration missing", { status: 503 });
  try {
    webpush.setVapidDetails(subject, publicKey, privateKey);
  } catch {
    return new Response("Invalid VAPID configuration", { status: 503 });
  }

  const db = createClient(supabaseUrl, key, options);
  const { data: jobs, error: claimError } = await db.rpc("claim_push_deliveries");
  if (claimError) return new Response("Queue unavailable", { status: 500 });

  let sent = 0;
  let failed = 0;
  let skipped = 0;
  await Promise.all(((jobs || []) as Delivery[]).map(async (job) => {
    const finish = async (status: "sent" | "skipped" | "pending" | "failed", nextAttemptAt?: string) => {
      const { error } = await db.from("push_deliveries").update({
        status,
        lease_id: null,
        ...(nextAttemptAt ? { next_attempt_at: nextAttemptAt } : {}),
      })
        .eq("notification_id", job.notification_id)
        .eq("subscription_id", job.subscription_id)
        .eq("lease_id", job.lease_id);
      if (error) throw new Error("Queue update failed.");
    };

    try {
      const [notificationResult, subscriptionResult] = await Promise.all([
        db.from("notifications")
          .select("id,user_id,actor_id,type,read,created_at,data,post_id,comment_id,group_id")
          .eq("id", job.notification_id).maybeSingle(),
        db.from("push_subscriptions")
          .select("id,user_id,endpoint,p256dh,auth_key,private_messages,group_messages,mentions,show_preview,created_at")
          .eq("id", job.subscription_id).maybeSingle(),
      ]);
      if (notificationResult.error || subscriptionResult.error) throw new Error("Delivery lookup failed.");
      const notification = notificationResult.data as NotificationRow | null;
      const subscription = subscriptionResult.data as SubscriptionRow | null;
      const age = notification ? Date.now() - Date.parse(notification.created_at) : Infinity;
      if (
        !notification
        || !subscription
        || notification.read
        || notification.user_id !== subscription.user_id
        || Date.parse(subscription.created_at) > Date.parse(notification.created_at)
        || age < 0
        || age > MAX_AGE_MS
        || !validEndpoint(subscription.endpoint)
      ) {
        await finish("skipped");
        skipped++;
        return;
      }

      if (
        (notification.type === "message" || notification.type === "group_message")
        && await hasMentionPushForMessage(db, notification, subscription)
      ) {
        await finish("skipped");
        skipped++;
        return;
      }

      const content = await buildPushContent(db, notification, subscription);
      if (!content) {
        await finish("skipped");
        skipped++;
        return;
      }

      await webpush.sendNotification(
        { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth_key } },
        JSON.stringify({
          notificationId: notification.id,
          title: content.title,
          body: content.body,
          url: content.url,
          tag: `kladriva-${content.contentId}`,
        }),
        {
          TTL: 120,
          timeout: 10_000,
          topic: content.contentId.replaceAll("-", "").slice(0, 32),
        },
      );
      await finish("sent");
      sent++;
    } catch (cause) {
      const status = pushFailureStatus(cause);
      if (status === 404 || status === 410) {
        const { error } = await db.from("push_subscriptions").delete().eq("id", job.subscription_id);
        if (!error) {
          skipped++;
          return;
        }
      }
      const retry = !status || status === 429 || status >= 500;
      await finish(
        retry && job.attempts < 5 ? "pending" : "failed",
        new Date(Date.now() + Math.min(300_000, 30_000 * 2 ** (job.attempts - 1))).toISOString(),
      );
      failed++;
    }
  }));

  return Response.json({ sent, failed, skipped, claimed: jobs?.length ?? 0 });
});
