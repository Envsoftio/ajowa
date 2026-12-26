<script setup lang="ts">
import type { ServiceRequestDetail, ServiceRequestStatus } from '~/types/domain'

definePageMeta({
  layout: 'resident',
  middleware: ['protected'],
  title: 'Service Request Detail',
})

const route = useRoute()
const api = useApi()
const toast = useToast()
const serviceRequests = useServiceRequests('resident')
const saving = ref(false)

const { data, pending, error, refreshing, refreshFailed, refresh } = useResidentAsyncData(
  `my-service-request-${route.params.id}`,
  () =>
    api<{
      ok: true
      data: ServiceRequestDetail
    }>(`/api/my/service-requests/${route.params.id}`, { showErrorToast: false }),
)

const ticketState = shallowRef<ServiceRequestDetail | null>(
  data.value?.data ?? null,
)
watch(
  data,
  (value) => {
    if (value?.data) {
      ticketState.value = value.data
    }
  },
  { immediate: true },
)
const ticket = computed(() => ticketState.value)

const addComment = async (payload: {
  visibility: 'RESIDENT_VISIBLE' | 'INTERNAL_NOTE' | 'SYSTEM'
  commentBody: string
}) => {
  saving.value = true
  try {
    await serviceRequests.addComment(String(route.params.id), payload)
    toast.add({ severity: 'success', summary: 'Update added', life: 10000 })
    await refresh()
  } finally {
    saving.value = false
  }
}

const uploadAttachment = async (files: File[]) => {
  saving.value = true
  try {
    for (const file of files) {
      await serviceRequests.uploadAttachment(String(route.params.id), file)
    }
    toast.add({
      severity: 'success',
      summary:
        files.length === 1 ? 'Attachment uploaded' : 'Attachments uploaded',
      detail:
        files.length === 1
          ? files[0]?.name
          : `${files.length} files uploaded successfully.`,
      life: 10000,
    })
    await refresh()
  } finally {
    saving.value = false
  }
}

const updateStatus = async (payload: {
  status: ServiceRequestStatus
  comment?: string | null
  reason?: string | null
}) => {
  saving.value = true
  try {
    await serviceRequests.updateStatus(String(route.params.id), payload)
    toast.add({ severity: 'success', summary: 'Ticket reopened', life: 10000 })
    await refresh()
  } finally {
    saving.value = false
  }
}

const showTimeline = ref(false)
const timelineCount = computed(
  () =>
    (ticket.value?.events.length ?? 0) + (ticket.value?.comments.length ?? 0),
)
</script>

<template>
  <div class="landing-page resident-ticket-detail">
    <ResidentListBack to="/my/service-requests" label="My requests" />
    <AppRefreshWarning v-if="refreshFailed" :refreshing="refreshing" @retry="refresh" />
    <AppSkeletonState v-if="pending" label="Loading the request" />
    <ResidentLoadError v-else-if="error" title="Couldn’t load the request" @retry="refresh" />
    <template v-else-if="ticket">
      <TicketSummaryCard :ticket="ticket" page-title />
      <section class="admin-two-column--wide resident-ticket-detail__content">
        <section class="surface-card">
          <div class="service-panel__header">
            <div>
              <h2>Updates and notes</h2>
            </div>
          </div>
          <TicketActionBar
            v-if="ticket.status === 'RESOLVED' || ticket.status === 'CLOSED'"
            :ticket="ticket"
            mode="resident"
            :saving="saving"
            @status="updateStatus"
          />
          <TicketCommentPanel
            :comments="ticket.comments"
            :saving="saving"
            @add="addComment"
          />
          <TicketAttachmentGallery
            :attachments="ticket.attachments"
            can-upload
            :uploading="saving"
            @upload="uploadAttachment"
          />
        </section>
        <section class="surface-card">
          <div class="service-panel__header">
            <div>
              <h2>Request history</h2>
            </div>
            <Button
              :label="showTimeline ? 'Hide history' : 'Show history'"
              :icon="showTimeline ? 'pi pi-angle-up' : 'pi pi-angle-down'"
              severity="secondary"
              text
              size="small"
              :aria-expanded="showTimeline"
              @click="showTimeline = !showTimeline"
            />
          </div>
          <p
            v-if="!showTimeline && timelineCount > 0"
            class="service-request-detail__timeline-hint"
          >
            {{ timelineCount }} timeline
            {{ timelineCount === 1 ? 'entry' : 'entries' }} available.
          </p>
          <TicketTimeline
            v-if="showTimeline"
            :events="ticket.events"
            :comments="ticket.comments"
          />
          <AppState
            v-if="timelineCount === 0"
            variant="empty"
            title="No timeline yet"
            message="Ticket activity will appear here."
          />
        </section>
      </section>
    </template>
  </div>
</template>

<style scoped>
.service-panel__header {
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
}

.service-panel__header,
.service-panel__header > div {
  display: flex;
  flex-wrap: wrap;
}

.service-panel__header > div {
  flex: 1;
  min-width: 0;
  gap: 0.25rem;
  display: grid;
  align-content: start;
}

.service-request-detail__timeline-hint {
  margin: 0;
  color: var(--color-muted);
  font-size: 0.9rem;
}

.resident-ticket-detail__content > .surface-card {
  min-width: 0;
}

@media (max-width: 768px) {
  .resident-ticket-detail :deep(.ticket-summary-card) {
    border: 1px solid var(--color-border);
    border-radius: var(--radius-lg);
  }

  .resident-ticket-detail :deep(.ticket-summary-card h1) {
    margin-top: 0.4rem;
    font-size: var(--resident-title);
    line-height: 1.25;
    letter-spacing: -0.025em;
    text-wrap: balance;
  }

  .resident-ticket-detail :deep(.ticket-comment-panel__bubble) {
    background: var(--color-bg);
    box-shadow: none;
    overflow-wrap: anywhere;
  }

  .resident-ticket-detail :deep(.ticket-comment-panel__bubble--mine) {
    background: color-mix(in srgb, var(--color-brand) 8%, var(--color-surface));
  }

  .resident-ticket-detail :deep(.ticket-comment-panel__bubble p) {
    font-size: 1rem;
    line-height: 1.55;
  }

  .resident-ticket-detail :deep(.ticket-comment-panel__bubble small) {
    font-size: var(--resident-meta);
    line-height: 1.4;
  }

  .resident-ticket-detail__content {
    gap: 0.85rem;
  }

  .service-panel__header {
    gap: 0.5rem;
    margin-bottom: 0.75rem;
  }

  .service-panel__header > div {
    flex: 1 1 9rem;
    overflow-wrap: anywhere;
  }

  .service-panel__header h2 {
    margin: 0;
    font-size: var(--resident-section);
  }

  .service-panel__header :deep(.p-button) {
    min-height: 2.75rem;
  }
}
</style>
