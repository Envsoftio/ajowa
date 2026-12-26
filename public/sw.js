const CACHE_NAME = 'ajowa-app-v9'
const DEFAULT_NOTIFICATION_LINK = '/my/notifications'
const APP_SHELL = [
  '/launch.html',
  '/manifest.webmanifest',
  '/ajowa-icon.svg',
  '/icons/ajowa-icon-192.png',
  '/icons/ajowa-icon-512.png',
  '/icons/ajowa-maskable-512.png',
]

const urlBase64ToUint8Array = (base64String) => {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const rawData = atob(base64)
  return Uint8Array.from([...rawData].map((char) => char.charCodeAt(0)))
}

const parsePushPayload = (event) => {
  if (!event.data) {
    return {}
  }

  try {
    const payload = event.data.json()
    return payload && typeof payload === 'object' ? payload : {}
  } catch {
    try {
      return { body: event.data.text() }
    } catch {
      return {}
    }
  }
}

const normalizeNotificationLink = (link) => {
  const rawLink = typeof link === 'string' && link.trim() ? link.trim() : DEFAULT_NOTIFICATION_LINK

  try {
    const url = new URL(rawLink, self.location.origin)

    if (url.origin !== self.location.origin || url.pathname.startsWith('//')) {
      return DEFAULT_NOTIFICATION_LINK
    }

    return `${url.pathname}${url.search}${url.hash}` || DEFAULT_NOTIFICATION_LINK
  } catch {
    return DEFAULT_NOTIFICATION_LINK
  }
}

const getNotificationActions = (actions) => {
  if (!Array.isArray(actions)) {
    return []
  }

  return actions
    .filter((action) => action && typeof action.action === 'string' && typeof action.title === 'string')
    .slice(0, 2)
    .map((action) => ({
      action: action.action,
      title: action.title,
      ...(typeof action.icon === 'string' ? { icon: action.icon } : {}),
    }))
}

const optionalText = (value) => (typeof value === 'string' && value.trim() ? value : undefined)

const isVisibleClient = (client) =>
  client && (client.visibilityState === 'visible' || client.focused === true)

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).catch(() => undefined))
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    Promise.all([
      caches.keys().then((keys) =>
        Promise.all(keys.filter((key) => key.startsWith('ajowa-app-') && key !== CACHE_NAME).map((key) => caches.delete(key))),
      ),
      self.registration.navigationPreload?.enable().catch(() => undefined),
    ]),
  )
  self.clients.claim()
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/api/')) return

  // Only this prerendered public document is reusable. Authenticated Nuxt
  // documents and API responses are never stored. Keep the next launch current
  // with the browser's parallel navigation preload, including new chunk URLs.
  if (request.mode === 'navigate' && url.pathname === '/launch.html') {
    const cached = caches.open(CACHE_NAME).then((cache) => cache.match('/launch.html')).catch(() => null)
    const latest = Promise.resolve(event.preloadResponse)
      .then((preloaded) => preloaded || fetch(request))
      .catch(() => null)
    event.waitUntil(latest.then(async (response) => {
      if (!response?.ok || response.redirected || new URL(response.url).pathname !== '/launch.html') return
      const copy = response.clone()
      const cache = await caches.open(CACHE_NAME)
      await cache.put('/launch.html', copy)
    }).catch(() => undefined))
    event.respondWith(cached.then(async (shell) => shell || await latest || Response.error()))
    return
  }

  if (request.mode === 'navigate') {
    event.respondWith(
      Promise.resolve(event.preloadResponse)
        .then((preloaded) => preloaded || fetch(request))
        .catch(
          () =>
            new Response('You are offline. Reconnect to open AJOWA.', {
              status: 503,
              statusText: 'Offline',
              headers: { 'Content-Type': 'text/plain; charset=utf-8' },
            }),
        ),
    )
    return
  }

  // Build manifests and payloads can change at a stable URL. Let HTTP handle them.
  const isVersionedAppAsset = /^\/_nuxt\/[^/]+\.(?:js|css|woff2?|svg|png|webp)$/.test(url.pathname)
  const isStaticAppAsset = APP_SHELL.includes(url.pathname)

  if (!isVersionedAppAsset && !isStaticAppAsset) return

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached

      return fetch(request).then((response) => {
        if (response.ok) {
          const copy = response.clone()
          event.waitUntil(
            caches
              .open(CACHE_NAME)
              .then((cache) => cache.put(request, copy))
              .catch(() => undefined),
          )
        }

        return response
      })
    }),
  )
})

self.addEventListener('push', (event) => {
  const payload = parsePushPayload(event)
  const title = optionalText(payload.title) || 'AJOWA'
  const options = {
    body: optionalText(payload.body) || '',
    icon: optionalText(payload.icon) || '/icons/ajowa-icon-192.png',
    badge: optionalText(payload.badge) || '/icons/ajowa-icon-192.png',
    image: optionalText(payload.image),
    tag: optionalText(payload.tag),
    renotify: payload.priority === 'EMERGENCY',
    data: {
      link: normalizeNotificationLink(payload.link),
    },
    actions: getNotificationActions(payload.actions),
  }

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      const hasVisibleClient = clients.some(isVisibleClient)

      clients.forEach((client) => {
        client.postMessage({
          type: 'AJOWA_PUSH_NOTIFICATION',
          payload,
        })
      })

      if (hasVisibleClient) {
        return undefined
      }

      return self.registration.showNotification(title, options).catch(() => undefined)
    }),
  )
})

// Only the mounted app acknowledges the message. Older or suspended windows
// fall back to a normal navigation instead of silently swallowing a tap.
const routeInApp = (client, link) => new Promise((resolve) => {
  const channel = new MessageChannel()
  const finish = (handled) => {
    clearTimeout(timeout)
    channel.port1.close()
    resolve(handled)
  }
  const timeout = setTimeout(() => finish(false), 600)
  channel.port1.onmessage = (event) => finish(event.data === 'accepted')
  try {
    client.postMessage({ type: 'AJOWA_OPEN_NOTIFICATION', link }, [channel.port2])
  } catch {
    finish(false)
  }
})

const openNotification = async (link) => {
  const target = new URL(link, self.location.origin)
  const resident = target.pathname.startsWith('/my/')
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  // Client.url can still be the initial document after client-side routing.
  const candidates = windows.filter((client) => client.frameType !== 'nested' && client.focus)
  const client = resident
    ? candidates.find((client) => new URL(client.url).pathname.startsWith('/my/')) ||
      candidates.find((client) => ['/launch.html', '/login', '/'].includes(new URL(client.url).pathname))
    : candidates[0]

  // The static shell starts Nuxt without waiting for an authenticated SSR document.
  const start = resident ? new URL('/launch.html', self.location.origin) : target
  if (resident) start.hash = encodeURIComponent(link)

  if (client) {
    const focused = await client.focus().catch(() => null)
    if (focused && resident && await routeInApp(client, link)) return
    if (client.navigate) {
      const navigated = await client.navigate(start.href).catch(() => null)
      if (navigated) {
        if (!focused) await navigated.focus().catch(() => undefined)
        return
      }
    }
  }
  return self.clients.openWindow(start.href)
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(openNotification(normalizeNotificationLink(event.notification.data?.link)))
})

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      const keyResponse = await fetch('/api/notifications/push/public-key', {
        credentials: 'include',
      })

      if (!keyResponse.ok) {
        return
      }

      const keyPayload = await keyResponse.json()
      const publicKey = keyPayload?.data?.publicKey

      if (!keyPayload?.data?.enabled || typeof publicKey !== 'string' || !publicKey) {
        return
      }

      const subscription =
        event.newSubscription ||
        (await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        }))

      await fetch('/api/my/notifications/push/subscribe', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(subscription.toJSON()),
      })
    })().catch(() => undefined),
  )
})
