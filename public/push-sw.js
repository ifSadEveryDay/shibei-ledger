/* 由 workbox.importScripts 引入，只处理推送与通知点击，不参与缓存。 */
self.addEventListener('push', (event) => {
  let data = { title: '拾贝记账', body: '', url: '/' }
  try {
    data = { ...data, ...event.data.json() }
  } catch {
    // 非 JSON 内容按默认标题显示
  }
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: '/icons/apple-touch-icon.png',
      data: { url: data.url },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = event.notification.data?.url || '/'
  // 已打开的窗口优先聚焦，避免重复开页面。
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      const existing = list.find((client) => 'focus' in client)
      if (existing) return existing.focus().then((client) => client.navigate?.(url))
      return self.clients.openWindow(url)
    }),
  )
})
