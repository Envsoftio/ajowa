<script setup lang="ts">
definePageMeta({
  layout: 'resident',
  middleware: ['protected'],
  title: 'My QR',
})

type MyQrResponse = {
  ok: true
  data: {
    access: null | {
      isGranted: boolean
      basis: string | null
      unpaidFlats: string[]
      totalFlats: number
      totalPaidFlats: number
      totalUnpaidFlats: number
      totalDue: number
      totalPaid: number
      totalBalance: number
      overrideState: string | null
      overrideReason: string | null
      computedAt: string
    }
    qr: null | {
      id: string
      imageDataUrl: string
      validUntil: string
      generatedAt: string
    }
    message?: string
  }
}

const api = useApi()
const { data, pending, refreshing, refreshFailed, error, refresh } = useResidentAsyncData('my-qr', () => api<MyQrResponse>('/api/qr/my-qr', { showErrorToast: false }))

const state = computed(() => data.value?.data)
const access = computed(() => state.value?.access ?? null)
const qr = computed(() => state.value?.qr ?? null)

const formatMoney = (value: number) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(value)

const formatDateTime = (value: string | null | undefined) =>
  value ? new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '-'
</script>

<template>
  <div class="landing-page">
    <section class="surface-card qr-access-panel">
      <header class="list-page__header">
        <div>
          <h1>Gate access</h1>
          <p v-if="!pending && !error && (!access?.isGranted || !qr)">One active QR is issued when linked access flats are paid, waived, or CAM-paid for the current access duration.</p>
        </div>
        <Button class="resident-refresh" :disabled="pending" :loading="refreshing" aria-label="Refresh gate access" label="Refresh" icon="pi pi-refresh" severity="secondary" outlined @click="() => refresh()" />
      </header>

      <AppRefreshWarning v-if="refreshFailed" :refreshing="refreshing" @retry="refresh" />
      <AppSkeletonState v-if="pending" variant="pass" label="Loading gate pass" />
      <ResidentLoadError v-else-if="error" title="Couldn’t load your pass" @retry="refresh" />
      <AppState
        v-else-if="!access"
        variant="empty"
        title="No current QR period"
        :message="state?.message ?? 'No billing period is active right now.'"
      />

      <div v-else class="qr-access-grid">
        <div class="qr-status-card" :class="{ 'qr-status-card--blocked': !access.isGranted }">
          <h2>{{ access.isGranted ? 'Access allowed' : 'Access blocked' }}</h2>
          <p v-if="access.isGranted">
            <template v-if="qr">Show this QR at the gate. </template>
            Guards only see your name and permitted flat labels.
          </p>
          <p v-else>
            Clear the blocking maintenance status to restore QR access.
          </p>

          <div class="qr-kpis">
            <span>{{ access.totalPaidFlats }}/{{ access.totalFlats }} flats clear</span>
            <strong>{{ formatMoney(access.totalBalance) }}</strong>
          </div>

          <Message v-if="access.overrideState" severity="warn" :closable="false">
            Manual override: {{ access.overrideState }}. {{ access.overrideReason }}
          </Message>

          <div v-if="access.unpaidFlats.length" class="qr-block-list">
            <strong>Blocking flat(s)</strong>
            <span v-for="flat in access.unpaidFlats" :key="flat">{{ flat }}</span>
          </div>
        </div>

        <div class="qr-image-card" :class="{ 'qr-image-card--ready': access.isGranted && qr }">
          <template v-if="access.isGranted && qr">
            <img :src="qr.imageDataUrl" alt="Gate access QR code" class="qr-image">
            <p>Valid until {{ formatDateTime(qr.validUntil) }}</p>
            <Button as="a" :href="qr.imageDataUrl" download="ajowa-gate-qr.png" label="Download" icon="pi pi-download" />
          </template>
          <AppState
            v-else
            variant="empty"
            title="QR unavailable"
            message="A QR will be generated automatically when access is allowed."
          />
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.qr-access-panel {
  display: grid;
  gap: 1rem;
}

.qr-status-card h2 {
  color: var(--color-success);
}

.qr-status-card--blocked h2 {
  color: var(--color-danger);
}

.qr-access-grid p {
  margin: 0;
  line-height: 1.5;
}

@media (max-width: 768px) {
  .qr-access-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .qr-image-card,
  .qr-status-card {
    border-radius: var(--radius-lg);
    padding: 1rem;
    font-size: 1rem;
    line-height: 1.5;
  }

  .qr-image-card--ready {
    order: -1;
  }

  .qr-image {
    width: min(100%, 18rem, 42dvh);
    image-rendering: pixelated;
  }

  .qr-status-card h2 {
    font-size: 1.25rem;
  }

  .qr-kpis {
    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
  }
}
</style>
