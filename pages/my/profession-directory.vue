<script setup lang="ts">
import type {
  ProfessionDirectoryEntry,
  ProfessionSummary,
} from '~/types/domain'

definePageMeta({
  layout: 'resident',
  middleware: ['protected'],
  title: 'Profession Directory',
})

type DirectoryResponse = {
  professions: ProfessionSummary[]
  items: ProfessionDirectoryEntry[]
}

const api = useApi()
const selectedProfessionId = ref('')

const { data, pending, error, refreshing, refreshFailed, changingFilters, refresh } = useResidentAsyncData(
  'my-profession-directory',
  (signal) =>
    api<{ ok: true; data: DirectoryResponse }>('/api/my/profession-directory', {
      signal,
      showErrorToast: false,
      query: {
        professionId: selectedProfessionId.value || undefined,
      },
    }),
  { watch: [selectedProfessionId] },
)

const professions = computed(() => data.value?.data.professions ?? [])
const entries = computed(() => data.value?.data.items ?? [])
const professionOptions = computed(() =>
  professions.value.map((profession) => ({
    label: profession.name,
    value: profession.id,
  })),
)

const selectedProfessionName = computed(
  () =>
    professions.value.find(
      (profession) => profession.id === selectedProfessionId.value,
    )?.name ?? '',
)

const clearFilter = () => {
  selectedProfessionId.value = ''
}
</script>

<template>
  <div class="landing-page profession-directory-page">
    <section class="list-page surface-card">
      <header class="list-page__header">
        <div>
          <h1>Profession directory</h1>
          <p>
            Flat owners whose profession and contact details are visible to
            members.
          </p>
        </div>
      </header>

      <div class="list-page__toolbar">
        <div class="list-page__filters">
          <Select
            v-model="selectedProfessionId"
            aria-label="Filter by profession"
            :loading="pending"
            :options="professionOptions"
            option-label="label"
            option-value="value"
            placeholder="Filter by profession"
            filter
          />
          <Button
            label="Clear"
            aria-label="Clear profession filter"
            icon="pi pi-times"
            severity="secondary"
            outlined
            :disabled="!selectedProfessionId"
            @click="clearFilter"
          />
        </div>
      </div>

      <AppRefreshWarning v-if="refreshFailed" :refreshing="refreshing" @retry="refresh" />
      <AppSkeletonState v-if="pending || changingFilters" label="Loading the directory" />
      <ResidentLoadError v-else-if="error" title="Couldn’t load the directory" @retry="refresh" />
      <AppState
        v-else-if="entries.length === 0"
        title="No listings"
        :message="
          selectedProfessionName
            ? `No public ${selectedProfessionName} listing is available.`
            : 'No public profession listing is available.'
        "
        icon="pi pi-briefcase"
        action-label="Refresh"
        @retry="refresh"
      />

      <div v-else class="profession-directory-list">
        <article
          v-for="entry in entries"
          :key="entry.id"
          class="profession-directory-row"
        >
          <div class="profession-directory-row__main">
            <div class="profession-directory-avatar">
              <i class="pi pi-briefcase" aria-hidden="true" />
            </div>
            <div>
              <h2>{{ entry.residentName }}</h2>
              <p>{{ entry.professionName }}</p>
              <p>{{ entry.flatLabels.join(', ') || 'Flat owner' }}</p>
            </div>
          </div>

          <p v-if="entry.adminNote" class="profession-directory-note">
            {{ entry.adminNote }}
          </p>

          <div class="profession-directory-actions">
            <Button
              v-if="entry.publicPhone"
              as="a"
              :href="`tel:${entry.publicPhone}`"
              icon="pi pi-phone"
              :label="entry.publicPhone"
              severity="secondary"
              outlined
            />
            <Button
              v-if="entry.publicEmail"
              as="a"
              :href="`mailto:${entry.publicEmail}`"
              icon="pi pi-envelope"
              :label="entry.publicEmail"
              severity="secondary"
              outlined
            />
          </div>
        </article>
      </div>
    </section>
  </div>
</template>

<style scoped>
.profession-directory-page {
  display: grid;
  gap: 1rem;
}

.profession-directory-list {
  display: grid;
  gap: 0.75rem;
}

.profession-directory-row {
  display: grid;
  gap: 0.85rem;
  padding: 1rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  min-width: 0;
  overflow-wrap: anywhere;
}

.profession-directory-row__main {
  display: flex;
  gap: 0.85rem;
  align-items: center;
  min-width: 0;
}

.profession-directory-row h2,
.profession-directory-row p {
  margin: 0;
}

.profession-directory-row h2 {
  margin-bottom: 0.25rem;
  line-height: 1.3;
  font-size: 1.05rem;
}

.profession-directory-row__main p:not(.eyebrow),
.profession-directory-note {
  color: var(--color-muted);
  font-size: 0.875rem;
  line-height: 1.45;
}

.profession-directory-avatar {
  display: grid;
  place-items: center;
  width: 2.5rem;
  height: 2.5rem;
  flex: 0 0 auto;
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
  color: var(--color-brand);
  background: var(--color-surface-strong);
}

.profession-directory-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}

.profession-directory-actions :deep(.p-button) {
  min-width: 0;
  max-width: 100%;
  white-space: normal;
  overflow-wrap: anywhere;
}

@media (max-width: 768px) {
  .profession-directory-page .list-page__toolbar {
    margin: 0;
    padding: 0;
    border: none;
  }

  .profession-directory-page .list-page__filters {
    grid-template-columns: minmax(0, 1fr) 2.75rem;
    padding: 0;
    border: none;
  }

  .list-page__filters :deep(.p-button-label) {
    display: none;
  }

  .profession-directory-row__main {
    align-items: flex-start;
  }

  @container resident (width < 20rem) {
    .profession-directory-avatar {
      display: none;
    }
  }

  .profession-directory-list,
  .profession-directory-row,
  .profession-directory-actions {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
  }

  .profession-directory-actions :deep(.p-button) {
    justify-content: flex-start;
    text-align: left;
    font-size: var(--resident-action);
    line-height: 1.4;
  }
}
</style>
