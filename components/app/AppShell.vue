<script setup lang="ts">
import type { AppNavItem, AppShellType } from '~/shared/shell'
import { canUserAccessRoute } from '~/shared/auth'
import { shellNavigation } from '~/shared/shell'

const props = defineProps<{
  shell?: AppShellType
}>()

const theme = useTheme()
const appStore = useAppStore()
const authStore = useAuthStore()
const route = useRoute()
const loading = useLoadingIndicator()
const shell = computed(() => props.shell ?? 'public')
const shellClass = computed(() => `app-shell--${shell.value}`)
const isCompactPublicShell = computed(() => shell.value === 'public' && route.meta.publicShell === 'compact')
const isLoading = computed(() => loading.isLoading.value)
const showLoadingOverlay = computed(() => isLoading.value)
const contentRef = ref<HTMLElement | null>(null)
const residentMobileNavOrder = [
  '/my/dues',
  '/my/service-requests',
  '/my/notices',
  '/my/qr',
]
const residentMobileNavRank = new Map(
  residentMobileNavOrder.map((path, index) => [path, index]),
)

const getPathname = (value: string) => value.split(/[?#]/)[0] || '/'

const canShowResidentNavItem = (item: AppNavItem) => {
  const me = authStore.me

  return !me || canUserAccessRoute(item.to, me.user)
}

const residentMobileNavItems = computed(() =>
  shellNavigation.resident
    .flatMap((group) => group.items)
    .filter((item) => residentMobileNavRank.has(getPathname(item.to)))
    .filter(canShowResidentNavItem)
    .sort(
      (left, right) =>
        (residentMobileNavRank.get(getPathname(left.to)) ?? 0) -
        (residentMobileNavRank.get(getPathname(right.to)) ?? 0),
    ),
)

const showResidentMobileNav = computed(() => shell.value === 'resident' && residentMobileNavItems.value.length > 0)

const isResidentNavItemActive = (item: AppNavItem) => {
  const pathname = getPathname(item.to)

  return route.path === pathname || route.path.startsWith(`${pathname}/`)
}

const activeNavIndex = computed(() => {
  const index = residentMobileNavItems.value.findIndex(isResidentNavItemActive)
  return appStore.sidebarOpen || index < 0 ? residentMobileNavItems.value.length : index
})

const getResidentMobileLabel = (item: AppNavItem) =>
  item.label
    .replace(/^My\s+/i, '')
    .replace(/Service Requests/i, 'Requests')
    .replace(/\s+Access$/i, '')

watch(
  () => route.fullPath,
  async (to, from) => {
    await nextTick()

    // The notice list restores its own position and focus when closing a detail.
    if (getPathname(from) === '/my/notices' && getPathname(to) === '/my/notices' && !route.query.notice) return
    contentRef.value?.scrollTo({ top: 0, left: 0, behavior: 'auto' })

    if (import.meta.client && window.matchMedia('(max-width: 768px)').matches) {
      window.scrollTo({ top: 0, left: 0, behavior: 'auto' })

      // The bars stay fixed. Incoming tabs can be used immediately.
      if (!showResidentMobileNav.value || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
      const start = residentMobileNavRank.get(getPathname(from))
      const end = residentMobileNavRank.get(getPathname(to))
      if (start == null || end == null || start === end) return
      const offset = Math.sign(end - start) * 14
      contentRef.value?.querySelector(':scope > .landing-page')?.animate(
        [{ transform: `translateX(${offset}px)`, opacity: 0.78 }, { transform: 'none', opacity: 1 }],
        { duration: 190, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
      )
    }
  },
)
</script>

<template>
  <div
    :class="[
      'app-shell',
      theme.isDark.value ? 'app-theme-dark' : 'app-theme-light',
      shellClass,
      { 'app-shell--public-compact': isCompactPublicShell },
      { 'app-shell--sidebar-collapsed': appStore.desktopSidebarCollapsed },
    ]"
  >
    <Toast :class="{ 'resident-toast': shell === 'resident' }" />
    <ConfirmDialog />
    <ResidentPhotoPreviewDialog />
    <AppNotificationListener />
    <Transition name="app-loading-fade">
      <div v-if="showLoadingOverlay" class="app-loading-overlay" role="status" aria-live="polite" aria-label="Loading">
        <div class="app-loading-card">
          <span class="app-loading-spinner" aria-hidden="true" />
          <span>Loading</span>
        </div>
      </div>
    </Transition>
    <div class="app-shell__layout">
      <AppSidebar v-if="!isCompactPublicShell" :shell="shell" />
      <div class="app-frame">
        <AppTopbar :shell="shell" :compact="isCompactPublicShell" />
        <Drawer
          v-model:visible="appStore.sidebarOpen"
          :position="shell === 'resident' ? 'bottom' : 'left'"
          class="app-mobile-drawer"
          :class="{ 'app-entry-drawer': isCompactPublicShell, 'resident-drawer': shell === 'resident' }"
          aria-label="Navigation"
        >
          <AppSidebar :shell="shell" :quick-links="shell === 'resident' ? residentMobileNavItems : undefined" />
        </Drawer>
        <main ref="contentRef" class="app-content">
          <AppBreadcrumb v-if="!isCompactPublicShell" :shell="shell" />
          <slot />
          <AppFooter v-if="shell === 'resident'" />
        </main>
        <AppFooter v-if="shell !== 'resident' && !isCompactPublicShell" />
        <nav
          v-if="showResidentMobileNav"
          class="resident-mobile-nav"
          :style="{ '--nav-count': residentMobileNavItems.length + 1, '--nav-index': activeNavIndex }"
          aria-label="Resident quick navigation"
        >
          <NuxtLink
            v-for="(item, index) in residentMobileNavItems"
            :key="item.to"
            :to="item.to"
            class="resident-mobile-nav__item"
            :class="{ 'is-active': index === activeNavIndex }"
            :aria-current="isResidentNavItemActive(item) ? 'page' : undefined"
          >
            <i :class="item.icon" aria-hidden="true" />
            <span>{{ getResidentMobileLabel(item) }}</span>
          </NuxtLink>
          <button
            type="button"
            class="resident-mobile-nav__item resident-mobile-nav__item--menu"
            :class="{ 'is-active': activeNavIndex === residentMobileNavItems.length }"
            :aria-expanded="appStore.sidebarOpen"
            aria-label="Open full menu"
            @click="appStore.setSidebar(true)"
          >
            <i class="pi pi-ellipsis-h" aria-hidden="true" />
            <span>More</span>
          </button>
        </nav>
      </div>
    </div>
  </div>
</template>
