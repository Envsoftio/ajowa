export default defineNuxtPlugin((nuxtApp) => {
  // Nuxt temporarily clears the fragment while hydrating prerendered HTML.
  const entryHash = window.location.pathname === '/launch.html' ? window.location.hash : ''
  nuxtApp.provide('pwaEntryHash', entryHash)
  if (!('serviceWorker' in navigator)) return

  const router = useRouter()
  const auth = useAuthStore()
  const handleNotification = (event: MessageEvent) => {
    const { type, link } = event.data ?? {}
    const port = event.ports[0]
    if (type !== 'AJOWA_OPEN_NOTIFICATION' || !port || typeof link !== 'string') return
    if (event.origin !== window.location.origin || !link.startsWith('/my/')) return

    const target = router.resolve(link)
    if (!target.matched.length || !target.path.startsWith('/my/')) return

    // Acknowledge before lazy route imports. The worker can release the click
    // immediately and a navigation guard may still protect an unsaved draft.
    port.postMessage('accepted')
    port.close()
    // A sleeping window can outlive its login. Recheck through the public
    // entry to preserve the target across login, even on the current route.
    const expiresAt = auth.me?.session.expiresAt
    if (!auth.me || (expiresAt && Date.parse(expiresAt) <= Date.now())) {
      window.location.assign('/launch.html#' + encodeURIComponent(link))
      return
    }

    const current = router.currentRoute.value
    if (target.path === current.path) {
      // Query-only navigation reuses the page. Reload the list for new notices.
      void refreshNuxtData()
      if (target.fullPath === current.fullPath) return
    }

    void router.push(target).catch(() => {
      // A chunk from a previous deploy may no longer exist.
      window.location.assign(target.fullPath)
    })
  }

  nuxtApp.hook('app:mounted', () => {
    navigator.serviceWorker.addEventListener('message', handleNotification)
    if (import.meta.hot) {
      import.meta.hot.dispose(() => navigator.serviceWorker.removeEventListener('message', handleNotification))
    }
    void navigator.serviceWorker.register('/sw.js').catch(() => {
      // PWA registration is progressive enhancement.
    })
  })
})
