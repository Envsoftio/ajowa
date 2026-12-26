<script setup lang="ts">
definePageMeta({
  layout: 'resident',
  middleware: ['protected'],
  title: 'Notices',
})

type Notice = {
  id: string
  title: string
  summary: string | null
  body: string
  priority: string
  isPinned: boolean
  publishedAt: string | null
  expiresAt: string | null
  attachmentFileId: string | null
  attachmentLabel: string | null
  attachmentUrl: string | null
  isRead: boolean
}

const api = useApi()
const route = useRoute()
const router = useRouter()
const { data, pending, refreshing, refreshFailed, error, refresh } = useResidentAsyncData('my-notices', () => api<{ ok: true; data: { items: Notice[] } }>('/api/my/notices', { showErrorToast: false }))
const notices = computed(() => data.value?.data.items ?? [])
const mobile = useResidentMobile()
const selectedNotice = computed(() => route.query.notice
  ? notices.value.find(notice => notice.id === route.query.notice)
  : notices.value[0],
)
const reading = computed(() => Boolean(route.query.notice))
const noticeList = ref<HTMLElement>()
const detailTitle = ref<HTMLElement>()
let listOffset = 0
let lastOpened: HTMLButtonElement | null = null
const dateFormatter = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
const publishedDate = (value: string) => dateFormatter.format(new Date(value))
const priorityLabels: Record<string, string> = { NORMAL: 'Normal', MEDIUM: 'Normal', HIGH: 'High', LOW: 'Low', EMERGENCY: 'Emergency' }

const readNotice = (notice: Notice, event: MouseEvent) => {
  lastOpened = event.currentTarget as HTMLButtonElement
  listOffset = noticeList.value?.closest('main')?.scrollTop ?? 0
  return navigateTo({ path: route.path, query: { ...route.query, notice: notice.id } })
}

const closeNotice = () => {
  if (window.history.state?.back === route.path) router.back()
  else void router.replace({ path: route.path, query: { ...route.query, notice: undefined } })
}

watch(reading, async (open) => {
  if (!mobile.value) return
  await nextTick()
  if (open) {
    detailTitle.value?.focus({ preventScroll: true })
  } else {
    noticeList.value?.closest('main')?.scrollTo({ top: listOffset, behavior: 'instant' })
    lastOpened?.focus({ preventScroll: true })
  }
})

// A direct link from the inbox also counts as opening a notice.
watch(() => reading.value && selectedNotice.value?.id, async (id) => {
  const notice = selectedNotice.value
  if (!id || !notice || notice.isRead) return
  try {
    await api(`/api/my/notices/${id}/read`, { method: 'POST' })
    if (data.value) {
      const items = notices.value.map(item => item.id === id ? { ...item, isRead: true } : item)
      data.value = { ...data.value, data: { items } }
    }
  } catch {
    // The API reports the failure. Keep the notice readable and its status unchanged.
  }
}, { immediate: true })
</script>

<template>
  <div class="landing-page">
    <section class="list-page surface-card">
      <header class="list-page__header">
        <div>
          <h1>Notices</h1>
          <p v-if="!mobile || !reading">Published society notices and pinned updates.</p>
        </div>
        <Button class="resident-refresh" :disabled="pending" :loading="refreshing" aria-label="Refresh notices" label="Refresh" icon="pi pi-refresh" severity="secondary" outlined @click="() => refresh()" />
      </header>

      <AppRefreshWarning v-if="refreshFailed" :refreshing="refreshing" @retry="refresh" />
      <template v-if="pending">
        <AppSkeletonState v-for="item in 3" :key="item" variant="notice" label="Loading notices" />
      </template>
      <ResidentLoadError v-else-if="error" title="Couldn’t load notices" @retry="refresh" />
      <AppState v-else-if="notices.length === 0" variant="empty" title="No notices" message="Published notices will appear here." />

      <div v-else class="notice-layout" :class="{ 'is-reading': reading }">
        <nav ref="noticeList" class="notice-list" aria-label="Society notices">
          <button v-for="notice in notices" :key="notice.id" type="button" class="notice-list__item" :class="{ 'is-active': selectedNotice?.id === notice.id }" @click="readNotice(notice, $event)">
            <span>
              <span v-if="notice.publishedAt || !notice.isRead" class="notice-meta">
                <span v-if="!notice.isRead" class="notice-unread">Unread</span>
                <time v-if="notice.publishedAt" :datetime="notice.publishedAt">{{ publishedDate(notice.publishedAt) }}</time>
              </span>
              <strong>{{ notice.title }}</strong>
              <small>{{ notice.summary || notice.body.slice(0, 110) }}</small>
            </span>
            <Tag v-if="notice.isPinned" value="Pinned" severity="warn" />
            <i class="pi pi-chevron-right" aria-hidden="true" />
          </button>
        </nav>
        <button type="button" class="notice-back resident-back-link" @click="closeNotice">
          <i class="pi pi-arrow-left" aria-hidden="true" />
          All notices
        </button>
        <article v-if="selectedNotice" :key="selectedNotice.id" class="notice-detail">
          <div class="admin-inline-actions">
            <Tag :value="priorityLabels[selectedNotice.priority] ?? selectedNotice.priority" :severity="selectedNotice.priority === 'EMERGENCY' ? 'danger' : selectedNotice.priority === 'HIGH' ? 'warn' : 'secondary'" />
            <Tag :value="selectedNotice.isRead ? 'Read' : 'Unread'" :severity="selectedNotice.isRead ? 'secondary' : 'success'" />
          </div>
          <h2 ref="detailTitle" tabindex="-1">{{ selectedNotice.title }}</h2>
          <time v-if="selectedNotice.publishedAt" class="notice-meta" :datetime="selectedNotice.publishedAt">{{ publishedDate(selectedNotice.publishedAt) }}</time>
          <p v-if="selectedNotice.summary" class="table-muted">{{ selectedNotice.summary }}</p>
          <p class="notice-body">{{ selectedNotice.body }}</p>
          <AppDocumentLink
            v-if="selectedNotice.attachmentUrl"
            :href="selectedNotice.attachmentUrl"
            :viewer-title="selectedNotice.attachmentLabel || 'Notice attachment'"
            icon="pi pi-paperclip"
            :label="selectedNotice.attachmentLabel || 'Open attachment'"
            severity="secondary"
            outlined
          />
        </article>
        <AppState v-else title="Notice unavailable" message="This notice may have expired or been removed." />
      </div>
    </section>
  </div>
</template>

<style scoped>
.notice-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  margin-bottom: 0.35rem;
  color: var(--color-muted);
  font-size: 0.8rem;
}

.notice-unread {
  color: var(--color-brand-strong);
  font-weight: 700;
}

.notice-detail h2:focus {
  outline: none;
}

.notice-layout .notice-back,
.notice-list__item > i {
  display: none;
}

.notice-list__item,
.notice-detail {
  border-radius: var(--radius-lg);
  overflow-wrap: anywhere;
}

.notice-list__item.is-active {
  box-shadow: none;
  background: color-mix(in srgb, var(--color-brand) 5%, var(--color-surface));
}

.notice-detail .notice-body {
  margin-top: 1rem;
  color: var(--color-text);
}

@media (max-width: 768px) {
  .notice-layout {
    grid-template-columns: minmax(0, 1fr);
    gap: 0.5rem;
  }

  .notice-layout.is-reading .notice-list,
  .notice-layout:not(.is-reading) .notice-detail {
    display: none;
  }

  .notice-layout.is-reading .notice-back {
    display: inline-flex;
    padding: 0;
    cursor: pointer;
    background: none;
    border: 0;
  }

  .notice-list__item {
    align-items: center;
    font-size: 1rem;
    line-height: 1.4;
  }

  .notice-list__item.is-active {
    background: var(--color-surface);
    border-color: var(--color-border);
  }

  .notice-list__item > span:first-child {
    flex: 1;
    min-width: 0;
  }

  .notice-list__item small {
    font-size: var(--resident-secondary);
    line-height: 1.5;
  }

  .notice-list__item > i {
    display: block;
    font-size: 0.8rem;
    color: var(--color-muted);
  }

  .notice-list__item:active {
    background: var(--color-brand-soft);
  }

  @media (prefers-reduced-motion: no-preference) {
    .notice-layout.is-reading .notice-detail {
      animation: read-notice 180ms var(--resident-ease);
    }

    @keyframes read-notice {
      from {
        opacity: 0;
        transform: translateX(0.75rem);
      }
    }
  }
}
</style>
