<script setup lang="ts">
import type { ServiceRequestSummary } from '~/types/domain'

definePageMeta({
  layout: 'resident',
  middleware: ['protected'],
  title: 'My Service Requests',
})

const api = useApi()
const query = reactive({ page: 1, pageSize: 20, search: '' })

const listRoot = useResidentListReturn(query)
const search = ref(query.search)

const { data, pending, refreshing, changingFilters, refreshFailed, error, refresh } = useResidentAsyncData(
  'my-service-requests',
  (signal) =>
    api<{ ok: true; data: { items: ServiceRequestSummary[]; total: number } }>(
      '/api/my/service-requests',
      {
        query,
        signal,
        showErrorToast: false,
      },
    ),
  { watch: [query] },
)

const tickets = computed(() => data.value?.data.items ?? [])

const onSearch = () => {
  query.page = 1
  query.search = search.value.trim()
}
</script>

<template>
  <div class="landing-page resident-service-requests">
    <section class="list-page surface-card resident-service-requests__panel">
      <header class="list-page__header">
        <div>
          <h1>My service requests</h1>
          <p>
            Track complaints, updates, and reopen resolved issues when needed.
          </p>
        </div>
        <div class="list-page__exports">
          <Button
            class="resident-service-requests__stats-button"
            label="View statistics"
            icon="pi pi-chart-bar"
            severity="secondary"
            outlined
            as="a"
            href="/my/service-request-statistics"
          />
          <Button
            label="Raise request"
            icon="pi pi-plus"
            as="router-link"
            to="/my/service-requests/new"
          />
        </div>
      </header>
      <NuxtLink
        to="/my/service-request-statistics"
        class="resident-service-requests__statistics-card"
        aria-label="View society-wide service request statistics"
      >
        <span class="resident-service-requests__statistics-icon">
          <i class="pi pi-chart-bar" aria-hidden="true" />
        </span>
        <span>
          <strong>Service request statistics</strong>
          <small>
            See opened, resolved, closed, active, overdue, category, and
            department trends across all society tickets.
          </small>
        </span>
        <i class="pi pi-arrow-right" aria-hidden="true" />
      </NuxtLink>
      <div class="list-page__toolbar resident-service-requests__toolbar">
        <IconField class="list-page__search">
          <InputIcon class="pi pi-search" />
          <InputText
            v-model="search"
            aria-label="Search ticket number, title, or location"
            placeholder="Search requests"
            @keydown.enter="onSearch"
          />
        </IconField>
        <Button
          class="resident-service-requests__search-button"
          label="Search"
          aria-label="Search service requests"
          title="Search"
          icon="pi pi-search"
          @click="onSearch"
        />
        <Button
          :disabled="pending"
          :loading="refreshing"
          class="resident-service-requests__refresh-button"
          label="Refresh"
          aria-label="Refresh service requests"
          title="Refresh"
          icon="pi pi-refresh"
          severity="secondary"
          outlined
          @click="() => refresh()"
        />
      </div>
      <AppRefreshWarning v-if="refreshFailed" :refreshing="refreshing" @retry="refresh" />
      <div v-if="pending || changingFilters" class="resident-ticket-list">
        <AppSkeletonState v-for="item in 2" :key="item" variant="ticket" label="Loading requests" />
      </div>
      <ResidentLoadError v-else-if="error" title="Couldn’t load requests" @retry="refresh" />
      <div v-else ref="listRoot" class="resident-ticket-list">
        <NuxtLink
          v-for="ticket in tickets"
          :key="ticket.id"
          :data-list-id="ticket.id"
          :to="`/my/service-requests/${ticket.id}`"
          class="resident-ticket-list__link"
          :aria-label="`View service request ${ticket.requestNumber}: ${ticket.title}`"
        >
          <TicketSummaryCard :ticket="ticket" compact>
            <template #action>
              <span class="resident-ticket-list__view">
                View details
                <i class="pi pi-arrow-right" aria-hidden="true" />
              </span>
            </template>
          </TicketSummaryCard>
        </NuxtLink>
        <AppState
          v-if="tickets.length === 0"
          variant="empty"
          :title="query.search ? 'No matching requests' : 'No service requests'"
          :message="query.search ? 'Try another ticket number, location or title.' : 'Raise a request when something needs attention.'"
        />
      </div>
      <ResidentPageControls
        v-model:page="query.page"
        :page-size="query.pageSize"
        :total="data?.data.total ?? 0"
        :busy="refreshing"
      />
    </section>
  </div>
</template>

<style scoped>
.resident-ticket-list {
  display: grid;
  gap: 0.85rem;
}

.resident-service-requests__statistics-card {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 0.85rem;
  padding: 0.9rem 1rem;
  color: inherit;
  text-decoration: none;
  border: 1px solid color-mix(in srgb, var(--color-brand) 30%, transparent);
  border-radius: var(--radius-lg);
  background: color-mix(in srgb, var(--color-brand) 7%, var(--color-surface));
  transition:
    border-color 160ms ease,
    background-color 160ms ease;
}

.resident-service-requests__statistics-card:hover,
.resident-service-requests__statistics-card:focus-visible {
  border-color: var(--color-brand);
  background: var(--color-brand-soft);
}

.resident-service-requests__statistics-card > span:nth-child(2) {
  display: grid;
  gap: 0.2rem;
}

.resident-service-requests__statistics-card small {
  color: var(--color-muted);
}

.resident-service-requests__statistics-icon {
  display: grid;
  width: 2.5rem;
  height: 2.5rem;
  place-items: center;
  color: var(--color-brand-strong);
  border-radius: 50%;
  background: color-mix(in srgb, var(--color-brand) 14%, transparent);
}

.resident-ticket-list__link {
  position: relative;
  display: grid;
  color: inherit;
  text-decoration: none;
  border-radius: var(--radius-lg);
}

.resident-ticket-list__link:focus-visible {
  outline: 3px solid color-mix(in srgb, var(--color-brand) 35%, transparent);
  outline-offset: 3px;
}

.resident-ticket-list__link :deep(.ticket-summary-card) {
  height: 100%;
  padding-bottom: 2.7rem;
  cursor: pointer;
  transition:
    border-color 160ms ease,
    box-shadow 160ms ease,
    transform 160ms ease;
}

@media (hover: hover) and (pointer: fine) {
  .resident-ticket-list__link:hover :deep(.ticket-summary-card) {
    border-color: color-mix(in srgb, var(--color-brand) 30%, var(--color-border));
    box-shadow: var(--shadow-lg);
    transform: translateY(-1px);
  }
}

.resident-ticket-list__link:active :deep(.ticket-summary-card) {
  background: var(--color-brand-soft);
}

.resident-ticket-list__view {
  position: absolute;
  right: 0.9rem;
  bottom: 0.8rem;
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  color: var(--color-brand-strong);
  font-size: 0.78rem;
  font-weight: 600;
}

@media (max-width: 768px) {
  .resident-service-requests__panel .resident-service-requests__stats-button,
  .resident-service-requests__statistics-card small {
    display: none;
  }

  .resident-service-requests__statistics-card {
    padding: 0.7rem 0.85rem;
    font-size: var(--resident-action);
    overflow-wrap: anywhere;
    background: var(--color-surface);
    border-color: var(--color-border);
  }

  .resident-service-requests__statistics-icon {
    width: auto;
    height: auto;
    background: transparent;
  }

  .resident-ticket-list__link :deep(.ticket-summary-card) {
    padding: 1rem;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-lg);
  }

  .resident-service-requests__panel {
    min-width: 0;
    grid-template-columns: minmax(0, 1fr);
    gap: 0.85rem;
  }

  .resident-service-requests__panel .resident-service-requests__toolbar {
    grid-template-columns: minmax(0, 1fr) auto auto;
    margin: 0;
    gap: 0.5rem;
    padding: 0;
    border: 0;
    background: transparent;
  }

  .resident-service-requests__toolbar :deep(.p-button) {
    width: 2.75rem;
    min-width: 2.75rem;
    padding-inline: 0;
  }

  .resident-service-requests__toolbar :deep(.p-button-label) {
    display: none;
  }

  .resident-ticket-list {
    grid-template-columns: minmax(0, 1fr);
    gap: 0.7rem;
  }

  .resident-ticket-list__link :deep(.ticket-summary-card__reference) {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.4rem;
  }

  .resident-ticket-list__link :deep(.ticket-summary-card h3) {
    margin-top: 0.5rem;
    font-size: var(--resident-section);
    line-height: 1.35;
  }

  .resident-ticket-list__view {
    position: static;
    font-size: var(--resident-meta);
    pointer-events: none;
  }

  @container resident (width < 19rem) {
    .resident-service-requests__panel .resident-service-requests__toolbar {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }

    .resident-service-requests__toolbar .list-page__search {
      grid-column: 1 / -1;
    }

    .resident-service-requests__toolbar :deep(.p-button) {
      width: 100%;
    }

    .resident-service-requests__toolbar :deep(.p-button-label) {
      display: inline;
      font-size: var(--resident-secondary);
    }
  }

  @container resident (width < 21rem) {
    .resident-service-requests__toolbar :deep(.p-iconfield > .p-inputicon) {
      display: none;
    }

    .resident-service-requests__toolbar :deep(.p-iconfield .p-inputtext) {
      padding-inline: 0.625rem;
    }
  }
}
</style>
