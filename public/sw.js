/* Affiche les payloads title/body/url/tag envoyés par l'Edge Function push-dispatcher. */
self.addEventListener("push", (event) => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch { payload = {}; }

  const rawPath = typeof payload.url === "string" ? payload.url : "/notifications";
  let url = "/notifications";
  try {
    const parsed = new URL(rawPath, self.location.origin);
    if (parsed.origin === self.location.origin) {
      if (typeof payload.notificationId === "string" && payload.notificationId) {
        parsed.searchParams.set("notification", payload.notificationId);
      }
      url = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
  } catch { /* Garde la route interne par défaut. */ }

  const title = typeof payload.title === "string" && payload.title ? payload.title : "Kladriva Post";
  const body = typeof payload.body === "string" ? payload.body : "Tu as reçu un nouveau message.";
  const tag = typeof payload.tag === "string" && payload.tag ? payload.tag : "kladriva-notification";
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
    if (clients.some((client) => client.visibilityState === "visible")) return;
    return self.registration.showNotification(title, {
      body,
      tag,
      data: { url, notificationId: payload.notificationId },
      renotify: false,
    });
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  let destination = new URL("/notifications", self.location.origin).href;
  try {
    const requested = new URL(event.notification.data?.url || "/notifications", self.location.origin);
    if (requested.origin === self.location.origin) destination = requested.href;
  } catch { /* Use the notifications page when a payload route is malformed. */ }
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
    const existing = clients.find((client) => new URL(client.url).origin === self.location.origin);
    if (existing) return existing.navigate(destination).then((windowClient) => windowClient?.focus());
    return self.clients.openWindow(destination);
  }));
});
