<script setup lang="ts">
import type { ServiceDepartment } from '~/types/domain'
import type { ServiceRequestCreatePayload } from '~/composables/useServiceRequests'

definePageMeta({
  layout: 'resident',
  middleware: ['protected'],
  title: 'Raise Service Request',
})

const api = useApi()
const toast = useToast()
const router = useRouter()
const serviceRequests = useServiceRequests('resident')
const saving = ref(false)
const createdTicket = ref<{ id: string; requestNumber: string } | null>(null)
const createIdempotencyKey = () =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random()}`
const pendingIdempotencyKey = ref(createIdempotencyKey())

const { data, pending, error, refreshing, refreshFailed, refresh } = useResidentAsyncData('service-request-options-resident', () =>
  api<{
    ok: true
    data: {
      flats: Array<{ id: string; label: string }>
      departments: ServiceDepartment[]
      staff: Array<{ id: string; fullName: string; email: string }>
    }
  }>('/api/service-requests/options', { showErrorToast: false }),
)

const submit = async (payload: ServiceRequestCreatePayload) => {
  if (saving.value) {
    return
  }

  saving.value = true

  try {
    const response = await serviceRequests.createTicket({
      ...payload,
      idempotencyKey: pendingIdempotencyKey.value,
    })
    createdTicket.value = response.data
    pendingIdempotencyKey.value = createIdempotencyKey()
    toast.add({
      severity: 'success',
      summary: 'Ticket created',
      detail: response.data.requestNumber,
      life: 10000,
    })
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="landing-page resident-ticket-create">
    <section class="hero-panel resident-ticket-create__hero">
      <NuxtLink to="/my/service-requests" class="resident-back-link">
        <i class="pi pi-arrow-left" aria-hidden="true" />
        My requests
      </NuxtLink>
      <h1>Raise a service request</h1>
      <p>
        Share the issue, location, priority, and preferred visit time so the
        operations team can route it quickly.
      </p>
    </section>

    <section v-if="createdTicket" class="surface-card ticket-success">
      <Tag severity="success" value="Created" rounded />
      <h2>{{ createdTicket.requestNumber }}</h2>
      <p>
        Your request is open. The team will review the route and update the
        timeline.
      </p>
      <div class="admin-inline-actions">
        <Button
          label="View ticket"
          icon="pi pi-eye"
          @click="router.push(`/my/service-requests/${createdTicket?.id}`)"
        />
        <Button
          label="View my tickets"
          icon="pi pi-list"
          severity="secondary"
          outlined
          @click="router.push('/my/service-requests')"
        />
      </div>
    </section>

    <AppSkeletonState v-else-if="pending" label="Loading request options" />
    <ResidentLoadError v-else-if="error" title="Couldn’t load request options" @retry="refresh" />
    <section v-else class="surface-card">
      <AppRefreshWarning v-if="refreshFailed" :refreshing="refreshing" @retry="refresh" />
      <TicketForm
        :flat-options="data?.data.flats ?? []"
        :saving="saving"
        @submit="submit"
      />
    </section>
  </div>
</template>

<style scoped>
.ticket-success {
  display: grid;
  gap: 0.75rem;
}

.ticket-success h2,
.ticket-success p {
  margin: 0;
}

@media (max-width: 768px) {
  .resident-ticket-create :deep(.p-selectbutton) {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    width: 100%;
  }

  .resident-ticket-create :deep(.p-togglebutton) {
    padding-inline: 0.125rem;
    min-height: 2.75rem;
    font-size: 0.875rem;
    white-space: normal;
    line-height: 1.3;
  }

  .resident-ticket-create :deep(.p-togglebutton-content) {
    padding-inline: 0.25rem;
    width: 100%;
    height: 100%;
  }

  .resident-ticket-create__hero {
    display: grid;
    gap: 0.45rem;
  }

  .resident-ticket-create__hero h1,
  .resident-ticket-create__hero p {
    margin: 0;
  }

  .resident-ticket-create__hero h1 {
    font-size: 1.3rem;
    line-height: 1.25;
  }

  .resident-ticket-create__hero p {
    font-size: 0.88rem;
    line-height: 1.45;
  }

  .ticket-success .admin-inline-actions,
  .ticket-success .admin-inline-actions :deep(.p-button) {
    width: 100%;
  }

  .ticket-success .admin-inline-actions :deep(.p-button) {
    justify-content: center;
  }
}
</style>
