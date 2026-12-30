<script setup lang="ts">
import Checkbox from 'primevue/checkbox'
import DataTable from 'primevue/datatable'
import {
  matchExpenseInvoices,
  uploadExpenseInvoice,
} from '~/shared/expense-invoices'
import {
  expenseLimit,
  type ExpenseImport,
  type ExpenseReview,
  type ExpenseTemplate,
} from '~/shared/expense-import'

definePageMeta({
  layout: 'admin',
  middleware: ['protected'],
  title: 'Import expenses',
})

const route = useRoute()
const api = useApi()
const endpoint = '/api/admin/finance/expense-import'
const start = ref(String(route.query.start ?? ''))
const end = ref(String(route.query.end ?? ''))
const period = computed(() => ({ start: start.value, end: end.value }))
const validDates = computed(
  () => !!start.value && !!end.value && start.value <= end.value,
)
const workbook = shallowRef<File>()
const invoices = shallowRef<File[]>([])
const request = shallowRef<ExpenseImport>()
const review = shallowRef<ExpenseReview>()
const staged = new Map<string, { id: string; time: number }>()
const reviewSection = ref<HTMLElement>()
const issue = ref('')
const busy = ref('')
const acknowledged = ref(false)
const issuesOnly = ref(false)
const inputKey = ref(0)
const invalid = computed(
  () => review.value?.rows.filter((r) => r.errors.length) ?? [],
)
const highValue = computed(
  () => review.value?.rows.filter((r) => r.highValue).length ?? 0,
)
const missing = computed(
  () => review.value?.rows.filter((r) => !r.checksum) ?? [],
)
function markAttached(id: string, file: string, checksum: string) {
  if (!review.value?.batchId) return
  review.value = {
    ...review.value,
    rows: review.value.rows.map((row) =>
      row.transactionId === id ? { ...row, file, checksum } : row,
    ),
  }
}
const requiredMissing = computed(
  () => missing.value.filter((r) => r.invoiceRequired).length,
)
const currency = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
})
const back = computed(() => ({
  path: '/admin/finance/transactions',
  query: {
    transactionType: 'EXPENSE',
    dateFrom: start.value || undefined,
    dateTo: end.value || undefined,
  },
}))

function clearReview() {
  request.value = undefined
  review.value = undefined
  acknowledged.value = false
  issuesOnly.value = false
  issue.value = ''
}
function reset() {
  staged.clear()
  clearReview()
  workbook.value = undefined
  invoices.value = []
  inputKey.value++
}
watch([start, end], reset)
function quarter(offset: number) {
  const [month, , year] = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
  })
    .format(new Date())
    .split('/')
    .map(Number)
  const first = Math.floor((month! - 1) / 3) * 3 + offset * 3
  start.value = new Date(Date.UTC(year!, first, 1)).toISOString().slice(0, 10)
  end.value = new Date(Date.UTC(year!, first + 3, 0)).toISOString().slice(0, 10)
}
function choose(event: Event, documents = false) {
  clearReview()
  const files = Array.from((event.target as HTMLInputElement).files ?? [])
  if (documents) invoices.value = files
  else workbook.value = files[0]
}
async function download() {
  if (busy.value || !validDates.value) return
  busy.value = 'download'
  issue.value = ''
  try {
    const { data } = await api<{ data: ExpenseTemplate }>(endpoint, {
      query: period.value,
      showErrorToast: false,
    })
    const { buildExpenseWorkbook } = await import('~/shared/expense-workbook')
    const bytes = await buildExpenseWorkbook(data)
    const link = document.createElement('a')
    link.href = URL.createObjectURL(
      new Blob([new Uint8Array(bytes)], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
    )
    link.download = `Expenses-${start.value}-to-${end.value}.xlsx`
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 10000)
  } catch (e) {
    issue.value = getApiErrorMessage(
      e,
      'Could not download the Excel template.',
    )
  } finally {
    busy.value = ''
  }
}

async function showReview() {
  await nextTick()
  reviewSection.value?.scrollIntoView({ block: 'start' })
}
async function preview() {
  if (busy.value || !workbook.value || !validDates.value) return
  clearReview()
  busy.value = 'review'
  try {
    const file = workbook.value
    if (!/\.xlsx$/i.test(file.name) || file.size > 3 * 1024 * 1024)
      throw new Error('Select the filled .xlsx template, up to 3 MB.')
    const { readExpenseWorkbook } = await import('~/shared/expense-workbook')
    const body = await readExpenseWorkbook(
      await file.arrayBuffer(),
      period.value,
    )
    await matchExpenseInvoices(body.rows, invoices.value)
    request.value = body
    review.value = (
      await api<{ data: ExpenseReview }>(endpoint, {
        method: 'POST',
        body,
        showErrorToast: false,
      })
    ).data
    await showReview()
  } catch (e) {
    issue.value =
      !request.value && e instanceof Error
        ? e.message
        : getApiErrorMessage(e, 'Review failed. Check the dates and worksheet.')
  } finally {
    busy.value = ''
  }
}
async function post() {
  if (
    !review.value?.token ||
    !request.value ||
    !acknowledged.value ||
    busy.value
  )
    return
  issue.value = ''
  busy.value = 'post'
  let uploading = ''
  try {
    const files: string[] = []
    const checksums = new Map(
      request.value.rows.map((r) => [r.file, r.checksum]),
    )
    for (const invoice of invoices.value) {
      uploading = invoice.name
      busy.value = `Uploading invoice ${files.length + 1} of ${invoices.value.length}`
      const checksum = checksums.get(invoice.name)!
      const key = checksum + invoice.name
      const cached = staged.get(key)
      if (cached && Date.now() - cached.time < 90 * 60 * 1000) {
        files.push(cached.id)
        continue
      }
      const id = await uploadExpenseInvoice(invoice, checksum, async (form) => {
        const { data } = await api<{ data: { id: string } }>(
          endpoint + '/invoice',
          { method: 'POST', body: form, retry: 0, showErrorToast: false },
        )
        return data.id
      })
      staged.set(key, { id, time: Date.now() })
      files.push(id)
    }
    staged.clear()
    busy.value = 'post'
    const body = { ...request.value, confirmation: review.value.token, files }
    review.value = (
      await api<{ data: ExpenseReview }>(endpoint, {
        method: 'POST',
        body,
        retry: 0,
        showErrorToast: false,
      })
    ).data
    request.value = undefined
    await showReview()
  } catch (e) {
    if (busy.value === 'post') {
      clearReview()
      issue.value = getApiErrorMessage(
        e,
        'Could not confirm the result. Check Transactions before retrying.',
      )
    } else {
      issue.value = `${uploading} failed. ${getApiErrorMessage(e, 'Check the file and connection.')} No expenses were posted. Retry to resume.`
    }
  } finally {
    busy.value = ''
  }
}
</script>

<template>
  <div class="landing-page expense-import">
    <section class="list-page surface-card">
      <header class="list-page__header">
        <div>
          <p class="eyebrow">Finance transactions</p>
          <h1>Import expenses</h1>
          <p>
            Add paid expenses for one date range. Existing transactions stay
            unchanged.
          </p>
        </div>
        <Button
          as="router-link"
          :to="back"
          label="View expenses"
          icon="pi pi-list"
          severity="secondary"
          outlined
        />
      </header>
      <div v-if="!review?.batchId" class="steps">
        <div class="step">
          <h2>1. Choose the expense period</h2>
          <div class="dates">
            <label
              >From<InputText
                id="start"
                v-model="start"
                type="date"
                :disabled="!!busy"
            /></label>
            <label
              >To<InputText
                id="end"
                v-model="end"
                type="date"
                :disabled="!!busy"
            /></label>
          </div>
          <div>
            <Button
              size="small"
              label="This quarter"
              text
              :disabled="!!busy"
              @click="quarter(0)"
            />
            <Button
              size="small"
              label="Previous quarter"
              text
              :disabled="!!busy"
              @click="quarter(-1)"
            />
          </div>
          <Message v-if="start && end && !validDates" severity="warn"
            >Choose an end date on or after the start date.</Message
          >
          <p>
            Use one row per paid expense, up to {{ expenseLimit }} rows. Set the
            account and mode once at the top of the sheet, then fill exceptions
            on individual rows. The expense date is also the payment date.
          </p>
          <Button
            label="Download Excel template"
            icon="pi pi-download"
            outlined
            severity="secondary"
            :loading="busy === 'download'"
            :disabled="!!busy || !validDates"
            @click="download"
          />
        </div>
        <div :key="inputKey" class="step">
          <h2>2. Upload the Excel sheet</h2>
          <label
            >Filled template (.xlsx)<input
              type="file"
              accept=".xlsx"
              :disabled="!!busy || !validDates"
              @change="choose($event)"
          ></label>
          <label
            >Invoice files (optional)<input
              type="file"
              multiple
              accept=".pdf,.jpg,.jpeg,.png"
              :disabled="!!busy || !validDates"
              @change="choose($event, true)"
          ></label>
          <p>
            The sheet alone is enough to post expenses. Add invoices later, or
            select PDF, JPEG or PNG files now (10 MB each). INV-123.pdf matches
            invoice INV-123.
          </p>
          <Button
            label="Review expenses"
            icon="pi pi-search"
            :loading="busy === 'review'"
            :disabled="!!busy || !validDates || !workbook"
            @click="preview"
          />
        </div>
      </div>
      <Message v-if="issue && !review?.token" severity="error">{{
        issue
      }}</Message>
    </section>
    <section
      v-if="review"
      ref="reviewSection"
      class="list-page surface-card review"
    >
      <header class="list-page__header">
        <div>
          <p class="eyebrow">{{ start }} to {{ end }}</p>
          <h2>
            {{ review.batchId ? 'Expenses posted' : '3. Review expenses' }}
          </h2>
          <p>
            {{ workbook?.name }} · {{ review.rows.length }}
            {{ review.rows.length === 1 ? 'expense' : 'expenses' }} ·
            {{ review.rows.length - missing.length }} with invoice files
          </p>
        </div>
        <strong v-if="!invalid.length" class="sum">{{
          currency.format(review.total)
        }}</strong>
      </header>
      <Message v-if="review.batchId" severity="success"
        >Posted all rows. Batch {{ review.batchId }}</Message
      >
      <Message v-if="missing.length && !invalid.length" severity="warn">
        {{ missing.length }}
        {{ missing.length === 1 ? 'expense has' : 'expenses have' }} no invoice
        attached.
        <span v-if="requiredMissing"
          >{{ requiredMissing }} required for follow-up.
        </span>
        <NuxtLink
          v-if="review.batchId"
          class="auth-inline-link follow-up"
          :to="{
            path: back.path,
            query: { ...back.query, attachment: 'missing', status: 'POSTED' },
          }"
          >View all missing invoices for this period</NuxtLink
        >
        <span v-else class="follow-up"
          >Posting includes the full amount. Attach invoices later.</span
        >
      </Message>
      <template v-if="invalid.length">
        <Message severity="error"
          >{{ invalid.length }}
          {{ invalid.length === 1 ? 'row needs' : 'rows need' }} attention.
          Correct the files and review again. Nothing has been saved.</Message
        >
        <label class="check"
          ><Checkbox v-model="issuesOnly" binary />Show only rows with
          errors</label
        >
      </template>
      <Message v-else-if="highValue && !review.batchId" severity="warn"
        >Check the {{ highValue }} highlighted high-value
        {{ highValue === 1 ? 'expense' : 'expenses' }} against your records
        before posting.</Message
      >
      <DataTable
        :key="String(issuesOnly)"
        :value="issuesOnly ? invalid : review.rows"
        data-key="row"
        :paginator="review.rows.length > 20"
        :rows="20"
        striped-rows
      >
        <Column field="row" header="Row" />
        <Column header="Status">
          <template #body="{ data }">
            <div v-if="data.errors.length" class="issues">
              {{ data.errors.join(' ') }}
            </div>
            <NuxtLink
              v-else-if="data.transactionId"
              :to="`/admin/finance/transactions/${data.transactionId}`"
              >View entry</NuxtLink
            >
            <Tag
              v-else
              :value="data.highValue ? 'High value' : 'Ready'"
              :severity="data.highValue ? 'warn' : 'success'"
            />
          </template>
        </Column>
        <Column field="date" header="Date" />
        <Column header="Expense"
          ><template #body="{ data }"
            ><strong>{{ data.title }}</strong>
            <p>{{ data.vendor }}</p>
            <p>{{ data.notes }}</p></template
          ></Column
        >
        <Column header="Amount"
          ><template #body="{ data }">{{
            data.errors.length
              ? data.amount
              : currency.format(Number(data.amount))
          }}</template></Column
        >
        <Column header="Invoice"
          ><template #body="{ data }"
            >{{ data.invoice || '—' }}
            <p v-if="data.checksum">{{ data.file }}</p>
            <Tag
              v-else
              :severity="data.invoiceRequired ? 'warn' : 'secondary'"
              :value="data.invoiceRequired ? 'Invoice due' : 'No file'"
            />
            <ExpenseInvoiceUpload
              v-if="data.transactionId && !data.checksum"
              :id="data.transactionId"
              :date="data.date"
              :amount="Number(data.amount)"
              :title="data.title"
              :vendor="data.vendor"
              @attached="
                (file, checksum) =>
                  markAttached(data.transactionId, file, checksum)
              "
            /> </template
        ></Column>
        <Column field="category" header="Category" />
        <Column header="Payment"
          ><template #body="{ data }"
            >{{ data.mode }} · {{ data.reference || data.invoice }}
            <p>{{ data.account }}</p></template
          ></Column
        >
      </DataTable>
      <Message v-if="issue && review.token" severity="error">{{
        issue
      }}</Message>
      <footer v-if="review.token">
        <label class="check">
          <Checkbox v-model="acknowledged" binary :disabled="!!busy" />
          <span
            >I verified the vendors, payment references, accounts{{
              highValue ? ', high-value expenses' : ''
            }}
            and total for <strong>{{ start }} to {{ end }}</strong
            >.</span
          >
        </label>
        <Button
          :label="
            issue && !busy
              ? 'Retry upload and post'
              : busy.startsWith('Uploading')
                ? busy
                : `Post ${review.rows.length} ${review.rows.length === 1 ? 'expense' : 'expenses'} · ${currency.format(review.total)}`
          "
          :disabled="!!busy || !acknowledged"
          :loading="!!busy"
          icon="pi pi-check"
          @click="post"
        />
      </footer>
      <Button
        v-if="review.batchId"
        label="Import another file"
        outlined
        severity="secondary"
        @click="reset"
      />
    </section>
  </div>
</template>

<style scoped>
.expense-import,
.expense-import > section {
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
}
.steps,
.dates {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1rem;
}
.steps {
  gap: 2rem;
  margin-block: 1rem;
}
.step,
.step label {
  display: grid;
  gap: 0.75rem;
  min-width: 0;
}
.step {
  grid-template-rows: auto auto auto 1fr auto;
  align-items: start;
}
.step label {
  font-size: 0.875rem;
  font-weight: 600;
  gap: 0.35rem;
}
.step input {
  width: 100%;
  min-width: 0;
}
.step input[type='file'] {
  padding: 0.5rem;
  border: 1px solid var(--p-form-field-border-color);
  border-radius: 0.4rem;
}
.step input::file-selector-button {
  cursor: pointer;
  margin-right: 0.7rem;
}
.step .p-button,
.review > .p-button {
  justify-self: start;
}
h2 {
  margin: 0;
  font-size: 1.15rem;
}
.step p,
.review p {
  margin: 0;
  color: var(--p-text-muted-color);
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.sum {
  font-size: 1.5rem;
}
.review {
  scroll-margin-top: 6rem;
}
.review > *,
.review .list-page__header > div {
  min-width: 0;
}
.review :deep(table) {
  min-width: 62rem;
}
.review :deep(td) {
  overflow-wrap: anywhere;
  max-width: 19rem;
}
.review :deep(td:nth-child(2)),
.review :deep(td:nth-child(3)),
.review :deep(td:nth-child(5)),
.review :deep(td .p-tag),
.review :deep(td .p-button) {
  white-space: nowrap;
  overflow-wrap: normal;
}
.review :deep(td:nth-child(2) .issues) {
  white-space: normal;
  overflow-wrap: anywhere;
}
.follow-up {
  margin-inline-start: 0.35rem;
}
.issues {
  color: var(--p-red-600);
  min-width: 14rem;
}
footer,
.check {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}
footer {
  flex-wrap: wrap;
  justify-content: space-between;
  margin-top: 1rem;
}
@media (max-width: 850px) {
  .steps {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (max-width: 480px) {
  .dates {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
