export function isMessageNotification(type) {
  return type === "message" || type === "group_message";
}

export function isRealtimeAlertNotification(type) {
  return isMessageNotification(type) || type === "mention";
}

export function messageNotificationHref(type, data) {
  if (type === "message" && typeof data?.conversation_id === "string") {
    return `/messages?c=${encodeURIComponent(data.conversation_id)}`;
  }
  if (type === "group_message" && typeof data?.group_id === "string") {
    return `/messages?g=${encodeURIComponent(data.group_id)}`;
  }
  return null;
}

export function notificationHref(type, data) {
  if (type === "mention") {
    if (typeof data?.message_id === "string" && typeof data?.conversation_id === "string") {
      return `/messages?c=${encodeURIComponent(data.conversation_id)}&msg=${encodeURIComponent(data.message_id)}`;
    }
    if (typeof data?.message_id === "string" && typeof data?.group_id === "string") {
      return `/messages?g=${encodeURIComponent(data.group_id)}&msg=${encodeURIComponent(data.message_id)}`;
    }
    if (typeof data?.post_id === "string") {
      const target = typeof data?.comment_id === "string"
        ? `?comment=${encodeURIComponent(data.comment_id)}`
        : "?mention=1";
      return `/p/${encodeURIComponent(data.post_id)}${target}`;
    }
  }
  return messageNotificationHref(type, data);
}

export function coalesceNotificationRows(rows) {
  const output = [];
  const byMessage = new Map();
  for (const row of rows) {
    const messageId = typeof row?.data?.message_id === "string" ? row.data.message_id : null;
    if (!messageId || !["message", "group_message", "mention"].includes(row.type)) {
      output.push(row);
      continue;
    }
    const existingIndex = byMessage.get(messageId);
    if (existingIndex === undefined) {
      byMessage.set(messageId, output.length);
      output.push(row);
    } else if (row.type === "mention" && output[existingIndex].type !== "mention") {
      output[existingIndex] = row;
    }
  }
  return output;
}

export function isMessageConversationVisible(type, data, pathname, search, visibility) {
  if (visibility !== "visible" || pathname !== "/messages") return false;
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  if (type === "mention") {
    if (typeof data?.conversation_id === "string") type = "message";
    else if (typeof data?.group_id === "string") type = "group_message";
    else return false;
  }
  if (type === "message") return params.get("c") === data?.conversation_id;
  if (type === "group_message") return params.get("g") === data?.group_id;
  return false;
}
