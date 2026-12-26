<script setup lang="ts">
import type { AmenityBookingDetail } from '~/types/domain'
import {
  amenityBookingStatusLabels,
  amenityBookingStatusSeverity,
} from '~/shared/amenity-bookings'

definePageMeta({
  layout: 'resident',
  middleware: ['protected'],
  title: 'Booking Detail',
})

const api = useApi()
const route = useRoute()
const toast = useToast()
const cancelDialogVisible = ref(false)
const cancelReason = ref('')
const saving = ref(false)

const bookingId = computed(() => String(route.params.id))

const { data, pending, error, refreshing, refreshFailed, refresh } = useResidentAsyncData(`my-amenity-booking-${bookingId.value}`, () =>
  api<{ ok: true; data: AmenityBookingDetail }>(`/api/my/amenity-bookings/${bookingId.value}`, { showErrorToast: false }),
)

const booking = computed(() => data.value?.data ?? null)
const canCancel = computed(() => ['REQUESTED', 'APPROVED'].includes(booking.value?.status ?? ''))

const formatDateTime = (value: string | null) =>
  value
    ? new Intl.DateTimeFormat('en-IN', {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(new Date(value))
    : '-'

const cancelBooking = async () => {
  if (!booking.value || saving.value) return

  saving.value = true
  try {
    await api(`/api/my/amenity-bookings/${booking.value.id}/cancel`, {
      method: 'POST',
      body: { reason: cancelReason.value || null },
    })
    toast.add({ severity: 'success', summary: 'Booking cancelled', life: 10000 })
    cancelDialogVisible.value = false
    cancelReason.value = ''
    await refresh()
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="landing-page">
    <ResidentListBack to="/my/amenity-bookings" label="My bookings" />
    <AppRefreshWarning v-if="refreshFailed" :refreshing="refreshing" @retry="refresh" />
    <AppSkeletonState v-if="pending" label="Loading the booking" />
    <ResidentLoadError v-else-if="error" title="Couldn’t load the booking" @retry="refresh" />
    <template v-else-if="booking">
      <section class="list-page surface-card booking-info">
        <header class="list-page__header">
          <div>
            <h1>{{ booking.bookingNumber }}</h1>
            <p>{{ booking.amenityName }} · {{ booking.flatLabel }}</p>
          </div>
          <div class="list-page__exports">
            <Tag :severity="amenityBookingStatusSeverity(booking.status)" :value="amenityBookingStatusLabels[booking.status]" rounded />
          </div>
        </header>

        <dl class="booking-detail-grid">
          <div>
            <dt>Date and time</dt>
            <dd>{{ formatDateTime(booking.startsAt) }} - {{ formatDateTime(booking.endsAt) }}</dd>
          </div>
          <div>
            <dt>Requester</dt>
            <dd>{{ booking.requesterName }}</dd>
          </div>
          <div>
            <dt>Guests</dt>
            <dd>{{ booking.guestCount ?? '-' }}</dd>
          </div>
          <div>
            <dt>Purpose</dt>
            <dd>{{ booking.purpose }}</dd>
          </div>
          <div>
            <dt>Resident notes</dt>
            <dd>{{ booking.residentNotes || '-' }}</dd>
          </div>
          <div>
            <dt>Decision reason</dt>
            <dd>{{ booking.decisionReason || '-' }}</dd>
          </div>
        </dl>
        <Button
          v-if="canCancel"
          label="Cancel booking"
          icon="pi pi-times"
          severity="danger"
          outlined
          @click="cancelDialogVisible = true"
        />
      </section>

      <section class="surface-card booking-timeline">
        <header>
          <h2>Status history</h2>
        </header>
        <p v-if="!booking.events.length">No status updates yet.</p>
        <div v-else class="booking-event-list">
          <article v-for="event in booking.events" :key="event.id" class="booking-event">
            <i class="pi pi-circle-fill" aria-hidden="true" />
            <div>
              <strong>{{ event.eventType.replaceAll('_', ' ') }}</strong>
              <p>{{ event.message || 'No note' }}</p>
              <span>{{ formatDateTime(event.createdAt) }} · {{ event.actorName || 'System' }}</span>
            </div>
          </article>
        </div>
      </section>
    </template>
    <AppState v-else variant="empty" title="Booking not found" message="This booking is unavailable or outside your flat access." />

    <Dialog v-model:visible="cancelDialogVisible" modal header="Cancel booking" class="p-dialog-custom" :style="{ width: 'min(92vw, 32rem)' }">
      <div class="admin-form-grid">
        <label class="admin-form-grid__full">
          <span>Reason</span>
          <Textarea v-model="cancelReason" rows="3" auto-resize placeholder="Optional cancellation reason" />
        </label>
      </div>
      <div class="admin-inline-actions dialog-actions amenity-dialog-actions">
        <Button label="Keep booking" severity="secondary" outlined @click="cancelDialogVisible = false" />
        <Button label="Cancel booking" icon="pi pi-times" severity="danger" :loading="saving" @click="cancelBooking" />
      </div>
    </Dialog>
  </div>
</template>

<style scoped>
.booking-detail-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 1rem;
  margin: 0;
}

.amenity-dialog-actions {
  margin-top: 1.5rem;
}

.booking-detail-grid div,
.booking-event {
  border: 1px solid var(--surface-border);
  border-radius: 8px;
  padding: 0.85rem;
  background: var(--surface-ground);
}

.booking-detail-grid dt,
.booking-event span {
  color: var(--text-color-secondary);
  font-size: 0.85rem;
}

.booking-detail-grid dd,
.booking-timeline h2,
.booking-timeline p {
  margin: 0;
}

.booking-timeline,
.booking-event-list {
  display: grid;
  gap: 0.85rem;
}

.booking-event {
  display: flex;
  gap: 0.75rem;
}

.booking-event i {
  color: var(--primary-color);
  font-size: 0.65rem;
  margin-top: 0.35rem;
}
@media (max-width: 768px) {
  .booking-info .list-page__header {
    gap: 0.5rem;
  }

  .booking-info .list-page__header h1 {
    font-size: 1.0625rem;
    overflow-wrap: anywhere;
  }

  .booking-info .list-page__exports {
    display: flex;
    width: auto;
    justify-content: start;
  }

  .booking-detail-grid {
    background: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-lg);
    grid-template-columns: minmax(0, 1fr);
    gap: 0;
    padding-inline: 1rem;
  }

  .booking-detail-grid div {
    padding: 0.75rem 0;
    border: 0;
    background: none;
    border-radius: 0;
    overflow-wrap: anywhere;
  }

  .booking-detail-grid div + div {
    border-top: 1px solid var(--color-border);
  }

  .booking-detail-grid dt {
    color: var(--color-muted);
    font-size: 0.8125rem;
    margin-bottom: 0.2rem;
  }

  .booking-detail-grid dd {
    font-size: 0.9375rem;
    line-height: 1.4;
    font-weight: 600;
  }
}
</style>
