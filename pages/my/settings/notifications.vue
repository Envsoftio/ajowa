<script setup lang="ts">
definePageMeta({
  layout: 'resident',
  middleware: ['protected'],
  title: 'Notification Settings',
})

type Preference = {
  category: string
  pushEnabled: boolean
  emailEnabled: boolean
  whatsappEnabled: boolean
  inAppEnabled: boolean
  quietHoursStart: string | null
  quietHoursEnd: string | null
  fallbackToMobileForWhatsapp: boolean
  preferredLanguage: string
  allowCriticalBypass: boolean
}

const api = useApi()
const toast = useToast()
const pushNotifications = usePushNotifications()
const preferences = ref<Preference[]>([])
const subscriptions = ref<{ id: string; deviceLabel: string | null; status: string; lastSeenAt: string | null }[]>([])
const pushState = ref('idle')
const pushMessage = ref('')
const saving = ref(false)
const saveError = ref('')

const notificationPermissionGuide = computed(() => {
  if (!import.meta.client) return []

  const userAgent = navigator.userAgent
  if (userAgent.includes('Firefox/')) {
    return [
      'Click the lock icon beside the address bar.',
      'Clear the blocked notification permission or set notifications to Allow.',
      'Reload AJOWA and click Enable push again.',
    ]
  }

  if (userAgent.includes('Safari/') && !userAgent.includes('Chrome/') && !userAgent.includes('CriOS/')) {
    return [
      'Open Safari Settings and select Websites.',
      'Choose Notifications and allow AJOWA.',
      'Return to AJOWA, reload the page, and click Enable push again.',
    ]
  }

  return [
    'Click the site controls icon beside the address bar.',
    'Open Site settings and set Notifications to Allow.',
    'Reload AJOWA and click Enable push again.',
  ]
})

const load = async () => {
  const response = await api<{ ok: true; data: { preferences: Preference[]; subscriptions: typeof subscriptions.value } }>('/api/my/settings/notifications', { showErrorToast: false })
  return response.data
}

const mobile = useResidentMobile()
const { data: settingsData, pending, refreshing, refreshFailed, error, refresh: refreshSettings } = useResidentAsyncData(
  'my-notification-settings',
  load,
)

const categoryLabels: Record<string, string> = {
  BILLING: 'Billing',
  PAYMENTS: 'Payments',
  ACCESS_QR: 'QR access',
  SERVICE_REQUESTS: 'Service requests',
  AMENITY_BOOKINGS: 'Amenity bookings',
  NOTICES_ANNOUNCEMENTS: 'Notices and announcements',
  ACCOUNT_ONBOARDING: 'Account setup',
  EMERGENCY_ALERTS: 'Emergency alerts',
}
const categoryName = (category: string) => categoryLabels[category] ?? category.replaceAll('_', ' ')
const channels = [
  ['pushEnabled', 'Push'],
  ['emailEnabled', 'Email'],
  ['whatsappEnabled', 'WhatsApp'],
  ['inAppEnabled', 'In-app'],
] as const
const enabledChannels = (row: Preference) =>
  channels.filter(([field]) => row[field]).map(([, label]) => label).join(' · ') || 'All channels off'

// The API returns database time values with seconds but accepts only HH:mm or null.
const normalize = (rows: Preference[]) => rows.map(row => ({
  ...row,
  quietHoursStart: row.quietHoursStart?.slice(0, 5) || null,
  quietHoursEnd: row.quietHoursEnd?.slice(0, 5) || null,
}))
const saved = ref('[]')
const dirty = computed(() => JSON.stringify(normalize(preferences.value)) !== saved.value)
const canSave = computed(() => dirty.value && !saving.value && !refreshing.value && !refreshFailed.value && !!settingsData.value)
watch(dirty, changed => { if (!changed) saveError.value = '' })
const openCategory = ref<string>()
const toggleCategory = async (category: string, event: MouseEvent) => {
  const button = event.currentTarget as HTMLButtonElement
  openCategory.value = openCategory.value === category ? undefined : category
  await nextTick()
  if (openCategory.value) button.scrollIntoView({ block: 'start', behavior: 'instant' })
}

const languageName = (language: string) => language === 'en' ? 'English' : language || 'Default language'

watch(settingsData, (settings) => {
  if (!settings) return
  if (!dirty.value) {
    preferences.value = normalize(settings.preferences)
    saved.value = JSON.stringify(preferences.value)
  }
  subscriptions.value = settings.subscriptions
}, { immediate: true })

onBeforeRouteLeave(to => to.path === '/login' || !dirty.value || window.confirm('Discard your unsaved notification changes?'))

const save = async () => {
  if (!canSave.value) return
  const submitted = normalize(preferences.value)
  saving.value = true
  saveError.value = ''
  try {
    await api('/api/my/settings/notifications', { method: 'PUT', body: { preferences: submitted }, showErrorToast: false })
    saved.value = JSON.stringify(submitted)
    if (settingsData.value) settingsData.value = { ...settingsData.value, preferences: submitted }
    toast.add({ severity: 'success', summary: 'Settings saved', life: 3000 })
  } catch (error) {
    saveError.value = getApiErrorMessage(error, 'Couldn’t save your changes. Please try again.')
  } finally {
    saving.value = false
  }
}

const subscribePush = async () => {
  const result = await pushNotifications.subscribe({ requestPermission: true, showErrorToast: true })
  pushState.value = result.state
  pushMessage.value = result.message ?? ''

  if (result.state === 'subscribed') {
    await refreshSettings()
  }
}
</script>

<template>
  <div class="landing-page">
    <section class="list-page surface-card">
      <header class="list-page__header">
        <div>
          <h1>Notification settings</h1>
          <p>Choose how and when to receive updates.</p>
        </div>
        <div class="list-page__exports">
          <Button label="Enable push" icon="pi pi-bell" severity="secondary" outlined @click="subscribePush" />
          <Button v-if="!mobile" label="Save" icon="pi pi-save" :loading="saving" :disabled="!canSave" @click="save" />
        </div>
      </header>

      <Message v-if="pushState === 'denied'" severity="warn">
        <div class="notification-permission-help">
          <strong>Notifications are blocked in this browser.</strong>
          <span>Turn them on from browser site settings, then try again.</span>
          <ol>
            <li v-for="step in notificationPermissionGuide" :key="step">{{ step }}</li>
          </ol>
        </div>
      </Message>
      <Message v-else-if="pushState && pushState !== 'idle' && pushState !== 'subscribed'" severity="warn">
        {{ pushMessage || pushState }}
      </Message>
      <Message v-if="pushState === 'subscribed'" severity="success">Push subscription refreshed.</Message>

      <Message v-if="!mobile && saveError && dirty" severity="error" role="alert">{{ saveError }}</Message>
      <AppRefreshWarning v-if="refreshFailed" :refreshing="refreshing" @retry="refreshSettings" />
      <AppSkeletonState v-if="pending" label="Loading notification settings" />
      <ResidentLoadError v-else-if="error" title="Couldn’t load notification settings" @retry="refreshSettings" />
      <AppState v-else-if="!preferences.length" title="No notification settings" message="No categories are available yet." action-label="Refresh" @retry="refreshSettings" />
      <AppDataTable v-else-if="!mobile" :value="preferences" responsive-layout="scroll" class="list-page__table">
        <Column field="category" header="Category"><template #body="{ data: row }">{{ categoryName(row.category) }}</template></Column>
        <Column header="Push"><template #body="{ data: row }"><ToggleSwitch v-model="row.pushEnabled" /></template></Column>
        <Column header="Email"><template #body="{ data: row }"><ToggleSwitch v-model="row.emailEnabled" /></template></Column>
        <Column header="WhatsApp"><template #body="{ data: row }"><ToggleSwitch v-model="row.whatsappEnabled" /></template></Column>
        <Column header="In-app"><template #body="{ data: row }"><ToggleSwitch v-model="row.inAppEnabled" /></template></Column>
        <Column header="Quiet hours">
          <template #body="{ data: row }">
            <div class="admin-inline-actions">
              <InputText v-model="row.quietHoursStart" type="time" aria-label="Quiet hours start" />
              <InputText v-model="row.quietHoursEnd" type="time" aria-label="Quiet hours end" />
            </div>
          </template>
        </Column>
        <Column header="Mobile fallback"><template #body="{ data: row }"><ToggleSwitch v-model="row.fallbackToMobileForWhatsapp" /></template></Column>
      </AppDataTable>

      <div v-else class="list-page__cards notification-preference-cards">
        <article v-for="row in preferences" :key="row.category" class="preference">
          <h2>
            <button
              type="button"
              :aria-expanded="openCategory === row.category"
              :aria-controls="`channels-${row.category}`"
              @click="toggleCategory(row.category, $event)"
            >
              <span>
                {{ categoryName(row.category) }}
                <small>{{ enabledChannels(row) }}</small>
              </span>
              <i :class="openCategory === row.category ? 'pi pi-chevron-up' : 'pi pi-chevron-down'" aria-hidden="true" />
            </button>
          </h2>
          <div v-show="openCategory === row.category" :id="`channels-${row.category}`" class="preference-options">
            <p>{{ languageName(row.preferredLanguage) }} · {{ row.allowCriticalBypass ? 'Critical bypass' : 'Standard' }}</p>
            <label v-for="[field, label] in channels" :key="field">
              {{ label }}
              <ToggleSwitch v-model="row[field]" :aria-label="`${categoryName(row.category)} ${label} notifications`" />
            </label>
            <label>
              <span>Use mobile as WhatsApp fallback</span>
              <ToggleSwitch
                v-model="row.fallbackToMobileForWhatsapp"
                :aria-label="`${categoryName(row.category)} mobile WhatsApp fallback`"
              />
            </label>
            <div class="notification-quiet-hours">
              <label>
                <span>Quiet start</span>
                <InputText v-model="row.quietHoursStart" type="time" />
              </label>
              <label>
                <span>Quiet end</span>
                <InputText v-model="row.quietHoursEnd" type="time" />
              </label>
            </div>
          </div>
        </article>
      </div>
      <div v-if="mobile && dirty && settingsData" class="preference-save">
        <p v-if="saveError" role="alert">{{ saveError }}</p>
        <Button :label="saveError ? 'Retry save' : 'Save changes'" icon="pi pi-check" :loading="saving" :disabled="!canSave" @click="save" />
      </div>
    </section>
  </div>
</template>

<style scoped>
.notification-permission-help {
  display: grid;
  gap: 0.5rem;
}

.notification-permission-help ol {
  margin: 0;
  padding-left: 1.25rem;
}
.notification-preference-cards {
  gap: 0;
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
}

.preference {
  min-width: 0;
  padding-inline: 1rem;
}

.preference + .preference {
  border-top: 1px solid var(--color-border);
}

.preference h2 {
  margin: 0;
}

.preference button,
.preference-options > label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  font-size: 0.9375rem;
  line-height: 1.4;
  min-height: 2.875rem;
  cursor: pointer;
}

.preference button {
  width: 100%;
  border: none;
  background: transparent;
  padding: 0.875rem 0;
  font-weight: 700;
  text-align: left;
  color: var(--color-text);
}

.preference button[aria-expanded="true"] {
  color: var(--color-brand-strong);
}

.preference small,
.preference-options p,
.preference-options .notification-quiet-hours {
  display: block;
  font-size: 0.8125rem;
  font-weight: 500;
  color: var(--color-muted);
  margin: 0.2rem 0 0;
}

.preference-options :deep(.p-toggleswitch) {
  flex-shrink: 0;
}

.preference-options .notification-quiet-hours {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 8.5rem), 1fr));
  padding-block: 0.75rem 1rem;
}

.preference-options :deep(input[type="time"]) {
  min-width: 0;
  text-align: left;
  scroll-margin-bottom: 5rem;
}

.preference-save {
  position: sticky;
  bottom: 0;
  background: var(--color-bg);
  padding-block: 0.5rem;
  z-index: 2;
}

.preference-save p {
  margin: 0 0 0.5rem;
  font-size: 0.875rem;
  color: var(--color-danger);
}

.preference-save :deep(.p-button) {
  width: 100%;
}
</style>
