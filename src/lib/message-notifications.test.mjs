import assert from "node:assert/strict";
import { test } from "node:test";
import {
  coalesceNotificationRows,
  isMessageConversationVisible,
  isMessageNotification,
  isRealtimeAlertNotification,
  messageNotificationHref,
  notificationHref,
} from "./message-notifications.mjs";

test("recognizes only the two message notification types", () => {
  assert.equal(isMessageNotification("message"), true);
  assert.equal(isMessageNotification("group_message"), true);
  assert.equal(isMessageNotification("comment"), false);
  assert.equal(isRealtimeAlertNotification("mention"), true);
});

test("routes private and group notices to their matching inbox thread", () => {
  assert.equal(messageNotificationHref("message", { conversation_id: "dm-1" }), "/messages?c=dm-1");
  assert.equal(messageNotificationHref("group_message", { group_id: "team 1" }), "/messages?g=team%201");
  assert.equal(messageNotificationHref("message", {}), null);
});

test("routes mentions to exact comment and message content", () => {
  assert.equal(notificationHref("mention", { post_id: "post-1", comment_id: "comment-2" }), "/p/post-1?comment=comment-2");
  assert.equal(notificationHref("mention", { post_id: "post-1" }), "/p/post-1?mention=1");
  assert.equal(notificationHref("mention", { conversation_id: "dm-1", message_id: "message-2" }), "/messages?c=dm-1&msg=message-2");
  assert.equal(notificationHref("mention", { group_id: "group-1", message_id: "message-2" }), "/messages?g=group-1&msg=message-2");
});

test("coalesces a message and mention alert for the same message in favor of the mention", () => {
  const rows = [
    { id: "message-notif", type: "group_message", data: { message_id: "message-1" } },
    { id: "mention-notif", type: "mention", data: { message_id: "message-1" } },
    { id: "other-notif", type: "message", data: { message_id: "message-2" } },
  ];
  assert.deepEqual(coalesceNotificationRows(rows).map((row) => row.id), ["mention-notif", "other-notif"]);
});

test("suppresses a banner only when its matching thread is visible", () => {
  assert.equal(isMessageConversationVisible("message", { conversation_id: "dm-1" }, "/messages", "?c=dm-1", "visible"), true);
  assert.equal(isMessageConversationVisible("message", { conversation_id: "dm-1" }, "/messages", "?c=dm-2", "visible"), false);
  assert.equal(isMessageConversationVisible("group_message", { group_id: "g-1" }, "/messages", "?g=g-1", "hidden"), false);
  assert.equal(isMessageConversationVisible("mention", { group_id: "g-1", message_id: "m-1" }, "/messages", "?g=g-1", "visible"), true);
});
