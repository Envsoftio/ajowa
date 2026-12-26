<script setup lang="ts">
type NotificationItem = {
  id: string
  title: string
  body: string
  deepLinkUrl: string | null
  priority: string
  isRead: boolean
  createdAt: string
  category: string | null
}

type NotificationResponse = {
  ok: true
  data: {
    items: NotificationItem[]
    total: number
    unreadCount: number
    page: number
    pageSize: number
  }
}

withDefaults(
  defineProps<{
    title?: string
    description?: string
  }>(),
  {
    title: 'Notifications',
    description: 'New updates will appear here.',
  },
)

const api = useApi()
const toast = useToast()
const route = useRoute()
const notificationsStore = useNotificationsStore()
const allStatus = 'ALL'
const anyPriority = 'ANY'
const query = reactive({ status: allStatus, priority: anyPriority, category: '' })

const resident = route.path.startsWith('/my/')
const page = ref(1)
const pageSize = resident ? 20 : 100
watch(query, () => { page.value = 1 }, { flush: 'sync' })
const { data, pending, refreshing, changingFilters, error, refreshFailed, refresh } = useResidentAsyncData(
  `notification-inbox-${route.path}`,
  (signal) =>
    api<NotificationResponse>('/api/my/notifications', {
      ...(resident ? { signal, showErrorToast: false } : {}),
      query: {
        page: page.value,
        pageSize,
        status: query.status === allStatus ? undefined : query.status,
        priority: query.priority === anyPriority ? undefined : query.priority,
        category: query.category || undefined,
      },
    }),
  { watch: [page, () => query.status, () => query.priority, () => query.category] },
)

const notifications = computed(() => data.value?.data.items ?? [])
const unreadCount = computed(() => data.value?.data.unreadCount ?? 0)
const priorityLabel = (priority: string) => {
  if (priority === 'MEDIUM') return 'Normal'
  if (priority === 'EMERGENCY') return 'Critical'
  return priority.charAt(0) + priority.slice(1).toLowerCase()
}

const refreshInbox = async () => {
  await Promise.all([refresh(), notificationsStore.refresh({ force: true })])
}

const updating = ref<string | null>(null)
const filtered = computed(() => query.status !== allStatus || query.priority !== anyPriority)

const markRead = async (item: NotificationItem) => {
  if (updating.value !== null) return
  updating.value = item.id
  try {
    if (!resident || !item.isRead) {
      await api(`/api/my/notifications/${item.id}/read`, { method: 'POST' })
      if (resident && item.deepLinkUrl) {
        // A slow inbox refresh should not hold up opening the destination.
        void refreshInbox()
      } else if (resident && query.status === 'unread' && notifications.value.length === 1 && page.value > 1) {
        page.value--
        await notificationsStore.refresh({ force: true })
      } else {
        await refreshInbox()
      }
    }
    if (item.deepLinkUrl) await navigateTo(item.deepLinkUrl)
  } finally {
    updating.value = null
  }
}

const markAllRead = async () => {
  if (updating.value !== null) return
  updating.value = 'all'
  try {
    const response = await api<{ ok: true; data: { updated: number } }>(
      '/api/my/notifications/read-all',
      { method: 'POST' },
    )
    toast.add({
      severity: 'success',
      summary: 'Notifications updated',
      detail: response.data.updated === 1 ? 'One notification marked as read.' : `${response.data.updated} notifications marked as read.`,
      life: resident ? 3000 : 10000,
    })
    if (resident && page.value > 1 && query.status === 'unread') {
      page.value = 1
      await notificationsStore.refresh({ force: true })
    } else {
      await refreshInbox()
    }
  } finally {
    updating.value = null
  }
}

const formatDate = (value: string) =>
  new Date(value).toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
</script>

<template>
  <section class="list-page surface-card" :class="{ 'resident-inbox': resident }">
    <header class="list-page__header">
      <div>
        <h1>{{ title }}</h1>
        <p v-if="!resident || (data && !changingFilters)">{{ unreadCount }} unread {{ unreadCount === 1 ? 'notification' : 'notifications' }}.</p>
      </div>
      <div class="list-page__exports">
        <Button
          label="Mark all read"
          icon="pi pi-check"
          severity="secondary"
          outlined
          :loading="resident && updating === 'all'"
          :disabled="unreadCount === 0 || (resident && (changingFilters || updating !== null))"
          @click="markAllRead"
        />
        <Button
          :class="{ 'resident-refresh': resident }"
          label="Refresh"
          aria-label="Refresh notifications"
          icon="pi pi-refresh"
          severity="secondary"
          outlined
          :disabled="resident && (pending || updating !== null)"
          :loading="resident && refreshing"
          @click="refreshInbox"
        />
      </div>
    </header>

    <div class="list-page__toolbar">
      <Select
        v-model="query.status"
        aria-label="Read status"
        :options="[{ label: 'All', value: allStatus }, { label: 'Unread', value: 'unread' }]"
        option-label="label"
        option-value="value"
      />
      <Select
        v-model="query.priority"
        aria-label="Priority"
        :options="[
          { label: 'Any priority', value: anyPriority },
          { label: 'Low', value: 'LOW' },
          { label: 'Normal', value: 'MEDIUM' },
          { label: 'High', value: 'HIGH' },
          { label: 'Critical', value: 'EMERGENCY' },
        ]"
        option-label="label"
        option-value="value"
      />
    </div>

    <AppRefreshWarning v-if="resident && refreshFailed" :refreshing="refreshing" @retry="refreshInbox" />
    <AppSkeletonState v-if="pending || (resident && changingFilters)" label="Loading notifications" />
    <ResidentLoadError v-else-if="resident && error" title="Couldn’t load notifications" @retry="refreshInbox" />
    <AppState
      v-else-if="notifications.length === 0"
      variant="empty"
      :title="resident && filtered ? 'No matching notifications' : 'No notifications'"
      :message="resident && filtered ? 'Change your filters to see other updates.' : description"
      :action-label="resident && filtered ? 'Clear filters' : ''"
      @retry="Object.assign(query, { status: allStatus, priority: anyPriority })"
    />

    <div v-else class="notification-list">
      <article
        v-for="item in notifications"
        :key="item.id"
        class="surface-card notification-row"
        :class="{ 'is-unread': !item.isRead }"
      >
        <div>
          <div class="admin-inline-actions">
            <Tag
              :value="priorityLabel(item.priority)"
              :severity="item.priority === 'EMERGENCY' ? 'danger' : item.priority === 'HIGH' ? 'warn' : 'secondary'"
            />
            <Tag
              :value="item.isRead ? 'Read' : 'Unread'"
              :severity="item.isRead ? 'secondary' : 'success'"
            />
          </div>
          <h2>{{ item.title }}</h2>
          <p>{{ item.body }}</p>
          <small>{{ formatDate(item.createdAt) }}</small>
        </div>
        <Button
          v-if="!resident || item.deepLinkUrl || !item.isRead"
          :disabled="resident && updating !== null"
          :loading="resident && updating === item.id"
          :aria-label="(item.deepLinkUrl ? 'Open ' : 'Mark as read — ') + item.title"
          :label="item.deepLinkUrl ? 'Open' : 'Mark read'"
          :icon="resident && !item.deepLinkUrl ? 'pi pi-check' : 'pi pi-arrow-right'"
          severity="secondary"
          outlined
          @click="markRead(item)"
        />
      </article>
    </div>
    <ResidentPageControls
      v-if="resident && !changingFilters"
      v-model:page="page"
      :page-size="pageSize"
      :total="data?.data.total ?? 0"
      :busy="refreshing || updating !== null"
    />
  </section>
</template>

<style scoped>
@media (max-width: 768px) {
  .resident-inbox .list-page__header {
    gap: 0.75rem;
  }

  .resident-inbox .list-page__exports {
    grid-template-columns: 1fr 2.75rem;
    gap: 0.5rem;
  }

  .resident-inbox .list-page__toolbar {
    align-items: stretch;
    grid-template-columns: minmax(0, 0.85fr) minmax(0, 1.15fr);
    margin: 0;
    padding: 0;
    border: 0;
    gap: 0.5rem;
  }

  .resident-inbox :deep(.p-select-label) {
    padding-inline: 0.75rem 0;
    font-size: 0.9375rem;
  }

  .resident-inbox :deep(.p-select-dropdown) {
    width: 2rem;
  }

  .resident-inbox .notification-row {
    grid-template-columns: minmax(0, 1fr);
    overflow-wrap: anywhere;
    gap: 0.75rem;
    padding: 1rem;
  }

  .resident-inbox .notification-row.is-unread {
    border: 1px solid color-mix(in srgb, var(--color-brand) 36%, var(--color-border));
  }

  .resident-inbox .notification-row h2 {
    font-size: 1rem;
    line-height: 1.35;
  }

  .resident-inbox .notification-row p {
    line-height: 1.5;
    font-size: 1rem;
  }

  .resident-inbox .notification-row small {
    display: block;
    margin-top: 0.625rem;
    font-size: var(--resident-meta);
    color: var(--color-muted);
  }
}
</style>
