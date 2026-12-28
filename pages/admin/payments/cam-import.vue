<script setup lang="ts">
import Checkbox from 'primevue/checkbox'
import DataTable from 'primevue/datatable'
import type {
  CamImport,
  CamPeriod,
  CamReview,
  CamTemplate,
} from '~/shared/cam-payment-import'
import type { BankAccount } from '~/types/domain'

definePageMeta({
  layout: 'admin',
  middleware: ['protected'],
  title: 'Import CAM payments',
})

const api = useApi()
const endpoint = '/api/admin/payments/cam-import'
const {
  data: options,
  pending,
  error,
  refresh,
} = await useAsyncData('cam-payment-import-options', async () => {
  const periods = await api<{ data: CamPeriod[] }>(endpoint)
  const accounts = await api<{ data: { items: BankAccount[] } }>(
    '/api/admin/finance/bank-accounts',
    { query: { isActive: 'true' } },
  )
  return {
    periods: periods.data.map((p) => ({
      ...p,
      display: `${p.label} · ${p.start} to ${p.end} · ${p.count} open`,
    })),
    accounts: accounts.data.items.map((a) => ({
      id: a.id,
      label: `${a.accountName} · ${a.bankName} · ${a.accountNumberMasked}`,
    })),
  }
})
const periodId = ref('')
const accountId = ref('')
const period = computed(() =>
  options.value?.periods.find((p) => p.id === periodId.value),
)
const account = computed(() =>
  options.value?.accounts.find((a) => a.id === accountId.value),
)
const busy = ref<'download' | 'review' | 'post' | null>(null)
const message = ref('')
const fileName = ref('')
const request = shallowRef<CamImport>()
const review = shallowRef<CamReview>()
const acknowledged = ref(false)
const issuesOnly = ref(false)
const paymentCount = computed(() => {
  const n = review.value?.rows.length ?? 0
  return `${n} payment${n === 1 ? '' : 's'}`
})
const invalid = computed(
  () => review.value?.rows.filter((r) => r.errors.length) ?? [],
)
const receipts = computed(
  () => new Map(review.value?.receipts.map((r) => [r.row, r])),
)
const input = ref<HTMLInputElement>()
const reviewSection = ref<HTMLElement>()
const lateRows = computed(
  () =>
    review.value?.rows
      .filter(
        (row) =>
          !row.errors.length && period.value && row.date > period.value.end,
      )
      .map((row) => row.row) ?? [],
)
async function showReview() {
  await nextTick()
  reviewSection.value?.scrollIntoView({ block: 'start' })
}
const inr = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
})
const money = (value: number | null) =>
  value === null ? '—' : inr.format(value)
function reset() {
  review.value = undefined
  request.value = undefined
  acknowledged.value = false
  issuesOnly.value = false
  fileName.value = ''
  message.value = ''
}
watch([periodId, accountId], reset)
async function download() {
  const selected = period.value
  if (!selected || busy.value) return
  busy.value = 'download'
  message.value = ''
  try {
    const { buildCamWorkbook } = await import('~/shared/cam-payment-workbook')
    const { data } = await api<{ data: CamTemplate }>(endpoint, {
      query: { periodId: selected.id },
    })
    const bytes = await buildCamWorkbook(data)
    const link = document.createElement('a')
    link.href = URL.createObjectURL(
      new Blob([new Uint8Array(bytes)], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
    )
    link.download = `CAM-payments-${selected.start}-to-${selected.end}.xlsx`
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 10000)
  } catch (e) {
    message.value = getApiErrorMessage(
      e,
      'Could not download the template. Refresh the periods and try again.',
    )
  } finally {
    busy.value = null
  }
}
async function upload(event: Event) {
  const element = event.target as HTMLInputElement
  const file = element.files?.[0]
  element.value = ''
  if (!file || !period.value || !account.value || busy.value) return
  reset()
  fileName.value = file.name
  busy.value = 'review'
  try {
    if (!/\.xlsx$/i.test(file.name) || file.size > 3 * 1024 * 1024)
      throw new Error('Select the filled .xlsx template, up to 3 MB.')
    const { readCamWorkbook } = await import('~/shared/cam-payment-workbook')
    const parsed = await readCamWorkbook(await file.arrayBuffer(), period.value)
    const body = {
      periodId: periodId.value,
      accountId: accountId.value,
      ...parsed,
    }
    request.value = body
    review.value = (
      await api<{ data: CamReview }>(endpoint, {
        method: 'POST',
        body,
        showErrorToast: false,
      })
    ).data
    await showReview()
  } catch (e) {
    message.value = request.value
      ? getApiErrorMessage(
          e,
          'Review failed. Check the account and file and try again.',
        )
      : e instanceof Error
        ? e.message
        : 'Cannot read this file.'
  } finally {
    busy.value = null
  }
}
async function post() {
  if (
    !request.value ||
    !review.value?.token ||
    !acknowledged.value ||
    busy.value
  )
    return
  busy.value = 'post'
  try {
    const body = { ...request.value, confirmation: review.value.token }
    review.value = (
      await api<{ data: CamReview }>(endpoint, {
        method: 'POST',
        body,
        showErrorToast: false,
        retry: 0,
      })
    ).data
    request.value = undefined
    await showReview()
  } catch (e) {
    reset()
    message.value = getApiErrorMessage(
      e,
      'Could not confirm the result. Check Payments for these references before uploading again.',
    )
  } finally {
    busy.value = null
  }
}
async function startOver() {
  reset()
  periodId.value = ''
  accountId.value = ''
  await refresh()
}
</script>

<template>
  <div class="landing-page cam-import">
    <section class="list-page surface-card">
      <header class="list-page__header">
        <div>
          <p class="eyebrow">Offline collections</p>
          <h1>Import CAM payments</h1>
          <p>
            Record office and bank payments against generated invoices for one
            billing period.
          </p>
        </div>
        <Button
          as="router-link"
          to="/admin/payments"
          label="All payments"
          icon="pi pi-list"
          severity="secondary"
          outlined
        />
      </header>
      <Message v-if="error" severity="error"
        >Could not load the billing periods or accounts.
        <Button label="Retry" text @click="refresh()"
      /></Message>
      <Message v-else-if="!pending && !options?.periods.length" severity="info"
        >No unlocked CAM periods have open invoices.</Message
      >
      <div v-else-if="!review?.batchId" class="steps">
        <div class="step">
          <h2>1. Download the template</h2>
          <label for="period">CAM billing period</label>
          <Select
            v-model="periodId"
            input-id="period"
            :options="options?.periods ?? []"
            option-label="display"
            option-value="id"
            placeholder="Select dates"
            filter
            :disabled="!!busy"
            :loading="pending"
          />
          <p>
            Fill the blue cells for paid flats only. Enter one full or partial
            payment per invoice. Leave unpaid rows blank.
          </p>
          <Button
            label="Download Excel template"
            icon="pi pi-download"
            severity="secondary"
            outlined
            :disabled="!period || !!busy"
            :loading="busy === 'download'"
            @click="download"
          />
        </div>
        <div class="step">
          <h2>2. Upload payments</h2>
          <label for="account">Deposit account for every row</label>
          <Select
            v-model="accountId"
            input-id="account"
            :options="options?.accounts ?? []"
            option-label="label"
            option-value="id"
            placeholder="Select deposit account"
            :disabled="!!busy"
            :loading="pending"
          />
          <p v-if="!pending && !options?.accounts.length">
            Configure an active deposit account before importing.
          </p>
          <p v-else>
            Use a unique office receipt number for cash or the actual bank or
            cheque reference. Uploading checks the file without saving payments.
          </p>
          <input
            ref="input"
            type="file"
            hidden
            accept=".xlsx"
            @change="upload"
          >
          <Button
            :label="review ? 'Replace Excel file' : 'Upload and review'"
            icon="pi pi-upload"
            :disabled="!period || !account || !!busy"
            :loading="busy === 'review'"
            @click="input?.click()"
          />
        </div>
      </div>
      <Message v-if="message" severity="error" role="alert">{{
        message
      }}</Message>
    </section>
    <section
      v-if="review && period && account"
      ref="reviewSection"
      class="list-page surface-card review"
    >
      <header class="list-page__header">
        <div>
          <h2>
            {{ review.batchId ? 'Payments recorded' : '3. Review payments' }} ·
            {{ paymentCount }}
          </h2>
          <p>{{ period.start }} to {{ period.end }} · {{ account.label }}</p>
          <p>{{ fileName }}</p>
        </div>
        <strong v-if="!invalid.length" class="sum">{{
          money(review.total)
        }}</strong>
      </header>
      <Message v-if="review.batchId" severity="success"
        >Saved {{ paymentCount }}. Receipt PDFs and notifications are queued.
        Batch {{ review.batchId }}</Message
      >
      <Message v-else-if="invalid.length" severity="error">
        {{ invalid.length }}
        {{ invalid.length === 1 ? 'row needs' : 'rows need' }} correction. No
        payments saved. Fix the sheet and upload it again.
        <Button
          :label="issuesOnly ? 'Show all rows' : 'Show errors only'"
          size="small"
          text
          @click="issuesOnly = !issuesOnly"
        />
      </Message>
      <p v-else>
        Balances include applicable fees on each payment date. Late payments
        stay on the selected invoice. No advances will be created.
      </p>
      <Message v-if="lateRows.length && !review.batchId" severity="warn">
        {{ lateRows.length }}
        {{ lateRows.length === 1 ? 'payment falls' : 'payments fall' }} after
        {{ period.end }}. Confirm these payments belong to this period.
      </Message>
      <DataTable
        :key="String(issuesOnly)"
        :value="issuesOnly ? invalid : review.rows"
        data-key="row"
        size="small"
        :paginator="review.rows.length > 25"
        :rows="25"
        scrollable
        striped-rows
      >
        <Column field="row" header="Row" />
        <Column header="Invoice">
          <template #body="{ data }"
            ><strong>{{ data.flat }}</strong
            ><br >{{ data.resident }}<br ><small>{{
              data.invoice
            }}</small></template
          >
        </Column>
        <Column header="Payment">
          <template #body="{ data }"
            >{{ data.date }} · {{ data.method
            }}<Tag
              v-if="data.date > period.end && !data.errors.length"
              value="After period"
              severity="warn"
            /><br >{{ data.reference
            }}<template v-if="data.bank"
              ><br >{{ data.bank }} · {{ data.chequeDate }}</template
            ><small v-if="data.notes"><br >{{ data.notes }}</small></template
          >
        </Column>
        <Column header="Before"
          ><template #body="{ data }">{{
            money(data.before)
          }}</template></Column
        >
        <Column header="Paid">
          <template #body="{ data }">
            <strong>{{
              data.errors.length
                ? data.amount || '—'
                : money(Number(data.amount))
            }}</strong>
            <small v-if="data.lateFee" class="fee"
              >Includes {{ money(data.lateFee) }} late fee</small
            >
          </template>
        </Column>
        <Column header="After"
          ><template #body="{ data }">{{ money(data.after) }}</template></Column
        >
        <Column :header="review.batchId ? 'Receipt' : 'Checks'">
          <template #body="{ data }">
            <a
              v-if="receipts.has(data.row)"
              :href="`/api/payments/${receipts.get(data.row)?.id}/receipt`"
              target="_blank"
              rel="noopener"
              >{{ receipts.get(data.row)?.number }}</a
            >
            <div v-else-if="data.errors.length" class="issues">
              {{ data.errors.join(' ') }}
            </div>
            <Tag
              v-else
              :value="data.after === 0 ? 'Full' : 'Partial'"
              :severity="data.after === 0 ? 'success' : 'info'"
            />
          </template>
        </Column>
      </DataTable>
      <footer v-if="review.token" class="confirm">
        <label>
          <Checkbox v-model="acknowledged" binary :disabled="!!busy" />
          <span>
            I checked the invoices, payers, references and total against the bank
            statement or office receipts. Apply these payments only to
            <strong>CAM {{ period.start }} to {{ period.end }}</strong>
            using {{ account.label }}.
          </span>
        </label>
        <Button
          :label="`Post ${paymentCount} · ${money(review.total)}`"
          icon="pi pi-check"
          :loading="busy === 'post'"
          :disabled="!!busy || !acknowledged"
          @click="post"
        />
      </footer>
      <Button
        v-if="review.batchId"
        label="Import another file"
        severity="secondary"
        outlined
        @click="startOver"
      />
    </section>
  </div>
</template>

<style scoped>
.cam-import,
.review,
.step {
  min-width: 0;
}
.steps {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 2rem;
  margin-block: 1rem;
}
.step {
  display: grid;
  align-content: start;
  gap: 0.75rem;
  grid-template-rows: auto auto auto 1fr auto;
}
.step .p-button,
.review > .p-button {
  justify-self: start;
}
.step h2,
.review h2 {
  font-size: 1.15rem;
  margin: 0;
}
.step p,
.review p {
  margin: 0;
  color: var(--p-text-muted-color);
  line-height: 1.55;
  overflow-wrap: anywhere;
}
.step label {
  font-size: 0.875rem;
  font-weight: 600;
}
.step .p-select {
  min-width: 0;
  width: 100%;
}
.sum {
  font-size: 1.5rem;
}
.issues {
  color: var(--p-red-600);
  min-width: 15rem;
  max-width: 26rem;
}
.cam-import,
.cam-import > section {
  grid-template-columns: minmax(0, 1fr);
}
.review {
  scroll-margin-top: 6rem;
}
.review > *,
.review .list-page__header > div {
  min-width: 0;
}
.review :deep(table) {
  min-width: 52rem;
}
.fee {
  display: block;
}
.review :deep(td) {
  overflow-wrap: anywhere;
  max-width: 22rem;
}
.confirm,
.confirm label {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}
.confirm {
  justify-content: space-between;
  flex-wrap: wrap;
  margin-top: 1rem;
}
@media (max-width: 850px) {
  .steps {
    grid-template-columns: minmax(0, 1fr);
  }
  .step :deep(.p-select-label) {
    white-space: normal;
  }
  .review {
    margin-bottom: 3rem;
  }
}
</style>
