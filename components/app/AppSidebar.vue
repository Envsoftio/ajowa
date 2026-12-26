<script setup lang="ts">
import type { AppNavGroup, AppNavItem, AppShellType } from '~/shared/shell'
import type { AuthMe } from '~/types/auth'
import { canUserAccessRoute } from '~/shared/auth'
import { shellNavigation } from '~/shared/shell'

const props = defineProps<{
  shell: AppShellType
  quickLinks?: AppNavItem[] | undefined
}>()

const appStore = useAppStore()
const authStore = useAuthStore()
const route = useRoute()

const getPathname = (value: string) => value.split(/[?#]/)[0] || '/'

const shouldShowNavItem = (item: AppNavItem, me: AuthMe) => {
  if (props.quickLinks?.some((link) => link.to === item.to) || !canUserAccessRoute(item.to, me.user)) {
    return false
  }

  if (getPathname(item.to) === '/verify-email') {
    return me.access.requiresEmailVerification
  }

  return true
}

const groups = computed<AppNavGroup[]>(() => {
  const navigation = shellNavigation[props.shell]
  const me = authStore.me

  if (!me) {
    return navigation
  }

  return navigation
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => shouldShowNavItem(item, me)),
    }))
    .filter((group) => group.items.length > 0)
})
const openGroups = ref<Record<string, boolean>>({})

const getGroupKey = (group: AppNavGroup) => `${props.shell}-${group.label}`
const getPanelId = (group: AppNavGroup) =>
  `sidebar-group-${getGroupKey(group)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')}`

const isItemActive = (item: AppNavItem) => {
  if (item.to === '/') return route.path === item.to
  return route.path === item.to || route.path.startsWith(`${item.to}/`)
}

const isGroupActive = (group: AppNavGroup) => group.items.some(isItemActive)
const isGroupOpen = (group: AppNavGroup) => openGroups.value[getGroupKey(group)] ?? isGroupActive(group)

const toggleGroup = (group: AppNavGroup) => {
  openGroups.value = {
    ...openGroups.value,
    [getGroupKey(group)]: !isGroupOpen(group),
  }
}

watch(
  () => [props.shell, route.path],
  () => {
    const next = { ...openGroups.value }

    groups.value.forEach((group) => {
      if (isGroupActive(group)) next[getGroupKey(group)] = true
    })

    openGroups.value = next
  },
  { immediate: true },
)
</script>

<template>
  <aside class="app-sidebar">
    <div class="app-sidebar__header">
      <button
        type="button"
        class="app-sidebar__close"
        aria-label="Close navigation"
        @click="appStore.closeSidebar()"
      >
        <i class="pi pi-times" aria-hidden="true" />
      </button>
      <strong v-if="quickLinks">More</strong>
      <NuxtLink v-else to="/" class="app-sidebar__brand" aria-label="AJOWA home">
        <AppBrandLogo />
      </NuxtLink>
      <p v-if="!quickLinks" class="eyebrow">Navigation</p>
    </div>
    <nav class="app-sidebar__nav" aria-label="Primary">
      <section
        v-for="group in groups"
        :key="group.label"
        class="app-sidebar__group"
        :class="{ 'is-open': isGroupOpen(group), 'is-active': isGroupActive(group) }"
      >
        <h3 v-if="quickLinks">{{ group.label }}</h3>
        <button
          v-else
          type="button"
          class="app-sidebar__group-toggle"
          :aria-expanded="isGroupOpen(group)"
          :aria-controls="getPanelId(group)"
          @click="toggleGroup(group)"
        >
          <span class="app-sidebar__group-title">
            <i :class="group.icon" aria-hidden="true" />
            {{ group.label }}
          </span>
          <i class="pi pi-chevron-down app-sidebar__group-chevron" aria-hidden="true" />
        </button>

        <div v-show="quickLinks || isGroupOpen(group)" :id="quickLinks ? undefined : getPanelId(group)" class="app-sidebar__group-items">
          <NuxtLink
            v-for="item in group.items"
            :key="item.label"
            :to="item.to"
            class="app-sidebar__link"
            active-class="is-active"
            @click="appStore.closeSidebar()"
          >
            <span class="app-sidebar__link-text">
              <i :class="item.icon" aria-hidden="true" />
              {{ item.label }}
            </span>
            <Badge v-if="item.badge" :value="item.badge" severity="contrast" />
          </NuxtLink>
        </div>
      </section>
    </nav>
  </aside>
</template>
