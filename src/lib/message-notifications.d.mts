export type NotificationRow = {
  type: string;
  data?: Record<string, unknown> | null;
};

export function isMessageNotification(type: string): boolean;
export function isRealtimeAlertNotification(type: string): boolean;
export function messageNotificationHref(type: string, data?: Record<string, unknown> | null): string | null;
export function notificationHref(type: string, data?: Record<string, unknown> | null): string | null;
export function coalesceNotificationRows<T extends NotificationRow>(rows: readonly T[]): T[];
export function isMessageConversationVisible(
  type: string,
  data: Record<string, unknown> | null | undefined,
  pathname: string,
  search: string,
  visibility: DocumentVisibilityState,
): boolean;
