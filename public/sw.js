// Minimal service worker. Its first job is to make the app installable on
// Android (Chrome requires a registered SW with a fetch handler). It does no
// caching — every request passes straight through to the network — so there is
// no stale-asset risk after deploys.
//
// 第二個工作:好友推播(FRIENDS-SPEC §4.3)。收到推播 → 顯示系統通知;點通知 → 開 App(已開著就切過去)。
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))
self.addEventListener('fetch', () => {
  // Intentionally empty: not calling respondWith lets the browser handle the
  // request normally. The handler's mere presence satisfies installability.
})

self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch (e) {
    data = { body: event.data ? event.data.text() : '' }
  }
  const scope = self.registration.scope
  const url = new URL(data.url || './', scope).href
  event.waitUntil(
    (async () => {
      // 收到就一定顯示:要不要推由伺服器判斷(看玩家在不在看遊戲)。
      // 12-08 拿掉「App 在前景就不顯示」:iOS 凍結的 App 會被誤認成還在畫面上,通知被吞掉;
      // 而且 iOS 收到推播不顯示通知,累積幾次會被收回推播資格。
      await self.registration.showNotification(data.title || '七手撲克', {
        body: data.body || '',
        icon: new URL('icon-192.png', scope).href,
        badge: new URL('icon-192.png', scope).href,
        tag: data.tag || undefined,
        renotify: !!data.tag,
        data: { url, kind: data.kind, from: data.from },
      })
    })(),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const d = event.notification.data || {}
  const scope = self.registration.scope
  event.waitUntil(
    (async () => {
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const app = wins.find((w) => w.url.startsWith(scope))
      if (app) {
        // App 已開著 → 切過去並告訴它(邀請 → 跳橫幅 / 過期提示)
        app.postMessage({ type: 'shp-push-click', kind: d.kind, from: d.from })
        if ('focus' in app) return app.focus()
        return
      }
      return self.clients.openWindow(d.url || scope)
    })(),
  )
})
