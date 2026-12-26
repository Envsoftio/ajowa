<script setup lang="ts">
import type { DataTablePageEvent } from 'primevue/datatable'
import type { AmenityBookingSummary, AmenitySummary } from '~/types/domain'
import {
  amenityBookingStatuses,
  amenityBookingStatusLabels,
  amenityBookingStatusSeverity,
  type AmenityBookingStatus,
} from '~/shared/amenity-bookings'

definePageMeta({
  layout: 'resident',
  middleware: ['protected'],
  title: 'My Bookings',
})

const api = useApi()
const mobile = useResidentMobile()
const router = useRouter()
const query = reactive({
  page: 1,
  pageSize: 20,
  search: '',
  status: '',
  amenityId: '',
})

const listRoot = useResidentListReturn(query)
const search = ref(query.search)

const bookingsAsyncData = useResidentAsyncData(
  'my-amenity-bookings',
  (signal) =>
    api<{ ok: true; data: { items: AmenityBookingSummary[]; total: number } }>('/api/my/amenity-bookings', {
      query,
      signal,
      showErrorToast: false,
    }),
  { watch: [query] },
)
const optionsAsyncData = useResidentAsyncData('my-amenity-options-list', () =>
  api<{ ok: true; data: { amenities: AmenitySummary[] } }>('/api/my/amenities', { showErrorToast: false }),
)

const { data, pending, refreshing, changingFilters, refreshFailed, error, refresh } = bookingsAsyncData
const { data: optionsData, pending: loadingAmenities, error: amenitiesError, refresh: refreshAmenities } = optionsAsyncData

const bookings = computed(() => data.value?.data.items ?? [])
const totalRecords = computed(() => data.value?.data.total ?? 0)
const amenities = computed(() => optionsData.value?.data.amenities ?? [])
const statusOptions = computed(() => [
  { label: 'All statuses', value: '' },
  ...amenityBookingStatuses.map((status) => ({ label: amenityBookingStatusLabels[status], value: status })),
])

const dateFormatter = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium' })
const formatDate = (value: string) => dateFormatter.format(new Date(value))

const timeFormatter = new Intl.DateTimeFormat('en-IN', { hour: '2-digit', minute: '2-digit' })
const formatTime = (value: string) => timeFormatter.format(new Date(value))

const onSearch = () => {
  query.page = 1
  query.search = search.value.trim()
}

const updateFilter = (key: 'status' | 'amenityId', value: string | null) => {
  query.page = 1
  query[key] = value ?? ''
}
</script>

<template>
  <div class="landing-page">
    <section class="list-page surface-card resident-bookings-panel">
      <header class="list-page__header">
        <div>
          <h1>My bookings</h1>
          <p>Track clubhouse and amenity requests across your linked flats.</p>
        </div>
        <div class="list-page__exports">
          <Button label="New booking" icon="pi pi-plus" as="router-link" to="/my/amenity-bookings/new" />
        </div>
      </header>

      <div class="list-page__toolbar">
        <IconField class="list-page__search">
          <InputIcon class="pi pi-search" />
          <InputText v-model="search" placeholder="Search bookings" aria-label="Search booking number or amenity" @keydown.enter="onSearch" />
        </IconField>
        <div class="list-page__filters">
          <Select
            :model-value="query.status"
            :options="statusOptions"
            option-label="label"
            option-value="value"
            placeholder="Status"
            @update:model-value="updateFilter('status', $event)"
          />
          <Select
            :model-value="query.amenityId"
            :options="amenities"
            option-label="name"
            option-value="id"
            show-clear
            placeholder="Amenity"
            :loading="loadingAmenities"
            :disabled="loadingAmenities || !!amenitiesError"
            @update:model-value="updateFilter('amenityId', $event)"
          />
          <Button label="Search" icon="pi pi-search" @click="onSearch" />
          <Button :disabled="pending" :loading="refreshing" label="Refresh" icon="pi pi-refresh" severity="secondary" outlined @click="() => refresh()" />
        </div>
      </div>

      <AppRefreshWarning v-if="amenitiesError" message="Couldn’t load the amenity filter." :refreshing="loadingAmenities" @retry="refreshAmenities" />
      <AppRefreshWarning v-if="refreshFailed" :refreshing="refreshing" @retry="refresh" />
      <AppSkeletonState v-if="pending || changingFilters" variant="receipt" label="Loading bookings" />
      <ResidentLoadError v-else-if="error" title="Couldn’t load bookings" @retry="refresh" />
      <AppState
        v-else-if="bookings.length === 0"
        variant="empty"
        title="No bookings found"
        message="Amenity booking requests will appear here after you submit them."
      />

      <template v-else>
        <AppDataTable
          :export-only="mobile"
          :value="bookings"
          export-source="/api/my/amenity-bookings"
          :export-query="query"
          export-name="my-amenity-bookings"
          paginator
          :first="(query.page - 1) * query.pageSize"
          :rows="query.pageSize"
          :total-records="totalRecords"
          :lazy="true"
          responsive-layout="scroll"
          class="list-page__table"
          data-key="id"
          @page="
            (event: DataTablePageEvent) => {
              query.page = Math.floor(event.first / event.rows) + 1
              query.pageSize = event.rows
            }
          "
        >
          <Column field="bookingNumber" header="Booking">
            <template #body="{ data: row }">
              <strong>{{ row.bookingNumber }}</strong>
              <p class="table-muted">{{ row.amenityName }}</p>
            </template>
          </Column>
          <Column field="flatLabel" header="Flat" />
          <Column field="startsAt" header="Date">
            <template #body="{ data: row }">
              {{ formatDate(row.startsAt) }}
              <p class="table-muted">{{ formatTime(row.startsAt) }} - {{ formatTime(row.endsAt) }}</p>
            </template>
          </Column>
          <Column field="guestCount" header="Guests">
            <template #body="{ data: row }">
              {{ row.guestCount ?? '-' }}
            </template>
          </Column>
          <Column field="status" header="Status">
            <template #body="{ data: row }">
              <Tag
                :severity="amenityBookingStatusSeverity(row.status as AmenityBookingStatus)"
                :value="amenityBookingStatusLabels[row.status as AmenityBookingStatus]"
                rounded
              />
            </template>
          </Column>
          <Column header="Actions" style="width: 120px">
            <template #body="{ data: row }">
              <Button icon="pi pi-eye" text rounded aria-label="View booking" @click="router.push(`/my/amenity-bookings/${row.id}`)" />
            </template>
          </Column>
        </AppDataTable>

        <div v-if="mobile" ref="listRoot" class="list-page__cards amenity-booking-cards">
          <article v-for="booking in bookings" :key="booking.id" :data-list-id="booking.id" class="list-card">
            <div class="list-card__header">
              <div>
                <h3>{{ booking.amenityName }}</h3>
                <p>{{ booking.flatLabel }} · {{ booking.bookingNumber }}</p>
              </div>
              <Tag
                :severity="amenityBookingStatusSeverity(booking.status)"
                :value="amenityBookingStatusLabels[booking.status]"
                rounded
              />
            </div>
            <div class="list-card__row">
              <span>Date</span>
              <strong>{{ formatDate(booking.startsAt) }}</strong>
            </div>
            <div class="list-card__row">
              <span>Time</span>
              <strong>{{ formatTime(booking.startsAt) }} - {{ formatTime(booking.endsAt) }}</strong>
            </div>
            <div class="admin-inline-actions">
              <Button label="View booking" icon="pi pi-arrow-right" icon-pos="right" size="small" outlined @click="router.push(`/my/amenity-bookings/${booking.id}`)" />
            </div>
          </article>
          <ResidentPageControls
            v-model:page="query.page"
            :page-size="query.pageSize"
            :total="totalRecords"
            :busy="refreshing"
          />
        </div>
      </template>
    </section>
  </div>
</template>

<style scoped>
@media (max-width: 768px) {
  .resident-bookings-panel .list-page__toolbar {
    margin-inline: 0;
    padding-inline: 0;
  }

  .resident-bookings-panel .list-page__filters :deep(.p-select-label) {
    padding-inline: 0.625rem 0;
  }

  .resident-bookings-panel .list-page__filters :deep(.p-select-dropdown) {
    width: 2rem;
  }

  .resident-bookings-panel .list-page__toolbar .list-page__filters {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .amenity-booking-cards .list-card__header {
    display: flex;
    flex-wrap: wrap-reverse;
    align-items: center;
    gap: 0.6rem;
  }

  .amenity-booking-cards .list-card__header > div {
    flex: 1 1 11rem;
  }

  .amenity-booking-cards .list-card__header p {
    margin-top: 0.3rem;
    font-size: var(--resident-secondary);
    line-height: 1.45;
  }

  .amenity-booking-cards .list-card__row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 0.75rem;
    font-size: 0.875rem;
    border: 0;
  }

  .amenity-booking-cards .admin-inline-actions :deep(.p-button) {
    width: 100%;
    margin-top: 0.5rem;
  }
}
</style>
