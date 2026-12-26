<script setup lang="ts">
import { isSafeRedirectPath } from '~/shared/auth'

definePageMeta({ path: '/launch.html', layout: false })

const auth = useAuthStore()
const { $pwaEntryHash } = useNuxtApp()
const router = useRouter()
const failed = ref(false)
const offline = ref(false)

// The notification destination travels in the fragment, never in the public HTML.
const notificationTarget = () => {
  try {
    const link = decodeURIComponent(String($pwaEntryHash || window.location.hash).slice(1))
    if (link.startsWith('/my/') && router.resolve(link).matched.length) return link
  } catch {
    // Malformed or obsolete notification. Use the normal landing page.
  }
  return null
}

const launch = async () => {
  failed.value = false
  const link = notificationTarget()
  let hint = link
  if (!hint) {
    try {
      hint = window.localStorage.getItem('ajowa:pwa-destination')
    } catch {
      // Storage is optional. The session determines the destination.
    }
  }
  // Load only public route code while the session is being checked.
  if (isSafeRedirectPath(hint)) void preloadRouteComponents(hint, router).catch(() => {})
  try {
    const me = await auth.fetchMe(false, { startup: true })
    const destination = link ?? me?.landingRoute ?? '/login'
    // Use the normal router so role, password, verification and login redirects still run.
    await router.replace(destination)
  } catch {
    offline.value = !navigator.onLine
    failed.value = true
  }
}

onMounted(launch)
</script>

<template>
  <main id="launch-status" aria-live="polite" :aria-busy="!failed">
    <header>
      <img src="/ajowa-icon.svg" alt="" width="40" height="40">
      AJOWA
    </header>
    <section v-if="failed" role="alert">
      <h1>{{ offline ? 'You’re offline' : 'Couldn’t open AJOWA' }}</h1>
      <p>Check your connection and try again.</p>
      <button id="launch-retry" type="button" @click="launch">Try again</button>
    </section>
    <div v-else class="launch-placeholder" role="status" aria-label="Opening AJOWA">
      <div /><div /><div /><div />
    </div>
  </main>
</template>

<style scoped>
#launch-status {
  min-height: 100dvh;
  max-width: 40rem;
  padding: calc(env(safe-area-inset-top) + 0.5rem) 1rem 1rem;
  margin: auto;
  color: var(--color-text);
}

header {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-weight: 800;
  font-size: 1.125rem;
}

img {
  background: #fff;
  border-radius: 0.5rem;
}

.launch-placeholder {
  display: grid;
  gap: 1rem;
  margin-top: 1.5rem;
}

.launch-placeholder div {
  border-radius: 1rem;
  background: color-mix(in srgb, var(--color-muted) 12%, transparent);
  height: 7rem;
}

.launch-placeholder div:first-child {
  width: 48%;
  height: 1.5rem;
}

.launch-placeholder div:nth-child(2) {
  height: 11rem;
}

@media (prefers-reduced-motion: no-preference) {
  .launch-placeholder {
    animation: breathe 1s ease-in-out infinite alternate;
  }

  @keyframes breathe {
    to { opacity: 0.6; }
  }
}

section {
  margin-top: 3rem;
}

h1 {
  font-size: 1.4rem;
}

button {
  background: var(--color-brand);
  color: var(--color-surface);
  font: inherit;
  font-weight: 600;
  border: 0;
  min-height: 2.75rem;
  border-radius: var(--radius-md);
  padding-inline: 1rem;
}
</style>
