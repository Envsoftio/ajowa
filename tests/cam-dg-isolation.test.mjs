import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const readSource = (path) => readFile(new URL(path, import.meta.url), 'utf8')
const sourceSlice = (source, start, end) => {
  const startIndex = source.indexOf(start)
  const endIndex = source.indexOf(end, startIndex)
  assert.notEqual(startIndex, -1, `Missing source marker: ${start}`)
  assert.notEqual(endIndex, -1, `Missing source marker: ${end}`)
  return source.slice(startIndex, endIndex)
}
const sha256 = (value) => createHash('sha256').update(value).digest('hex')

test('locks the established CAM calculator and CAM PDF section', async () => {
  const source = await readSource('../server/utils/billing.ts')

  assert.equal(
    sha256(sourceSlice(
      source,
      'export const computeBillingDueAmounts',
      'export const computeDgAwareBillingDueAmounts',
    )),
    'c693708df8ac4bc3c26184ef7800e72577aa77596db3ccc1044ffa581793482a',
  )
  assert.equal(
    sha256(sourceSlice(
      source,
      'export const resolveBillingDueAmountsForDisplay',
      'export const resolveDgAwareBillingDueAmountsForDisplay',
    )),
    '69aa2d3dc2c0bc2cefd48d4241b3aa523967769d1cee596d5ef9117acaf133ab',
  )
  assert.equal(
    sha256(sourceSlice(
      source,
      '  const buildMaintenanceInvoiceSection =',
      '  const buildDgBillNoticeSection =',
    )),
    // Includes the payment QR layout introduced in 4964ef8 and b6913d3.
    '63bdbbffd20915d0e070afa41bb3075a05443d7657a58faaa150654facb1d667',
  )
})

test('generated UPI QR codes use each bill section’s own payable amount', async () => {
  const source = await readSource('../server/utils/billing.ts')
  assert.match(source, /buildUpiPaymentPayload\(due, invoiceTotal, bill\.maintenanceBillNumber\)/)
  assert.match(source, /buildUpiPaymentPayload\(due, dgNetPayable, bill\.dgBillNumber\)/)
})

test('keeps prior CAM and DG balances in separate PDF buckets', async () => {
  const source = await readSource('../server/utils/billing.ts')

  assert.match(source, /totals\.dg \+= computed\.balanceAmount/)
  assert.match(source, /totals\.nonDg \+= computed\.balanceAmount/)
  assert.match(
    source,
    /previousNonDgOutstanding: previousOutstanding/,
  )
  assert.match(
    source,
    /previousOutstandingAmount: dgCharges\.length > 0\s*\? previousDgOutstanding\s*: previousOutstanding/,
  )
})

test('does not let an optional DG advance request hide resident CAM dues', async () => {
  const source = await readSource('../pages/my/dues.vue')

  assert.match(source, /useResidentAsyncData\('my-dues'/)
  assert.match(source, /useResidentAsyncData\('my-dg-advances'/)
  assert.doesNotMatch(source, /Promise\.all\(\[\s*api<DuesResponse>/)
  assert.match(
    source,
    /api<DgAdvanceSummaryResponse>\('\/api\/my\/dg-advances'\)\.catch\(\(\) => \(\{/,
  )
  assert.match(source, /items: \[\],\s*totalAvailable: 0,/)
})

test('adds the DG source column only when a DG row is exported', async () => {
  const source = await readSource('../server/api/admin/billing/dues/index.get.ts')

  assert.match(
    source,
    /const includeDgSource = items\.some\(\s*\(item\) => item\.billingPeriodChargeType === 'DG_SET'/,
  )
  assert.match(source, /\.\.\.\(includeDgSource\s*\? \{\s*Source:/)
  assert.match(source, /\.\.\.\(includeDgSource \? \[\{ wch: 24 \}\] : \[\]\)/)
})

test('requires and persists a payment charge type for every allocation mode', async () => {
  const payments = await readSource('../server/utils/payments.ts')
  const manualPayment = await readSource('../server/utils/manual-payment.ts')

  assert.match(payments, /chargeType: paymentChargeTypeSchema/)
  assert.match(payments, /filters\.push\(`bp\.charge_type = \$\$\{params\.length\}`\)/)
  assert.match(
    payments,
    /Every selected due must be an open \$\{input\.chargeType === 'DG_SET'/,
  )
  assert.match(manualPayment, /charge_type,[\s\S]*input\.chargeType/)
})

test('keeps excess and existing advances within the exact payment type', async () => {
  const payments = await readSource('../server/utils/payments.ts')
  const advance = await readSource('../server/utils/payment-advance.ts')

  assert.match(payments, /applicable_charge_type = \$3/)
  assert.doesNotMatch(
    payments,
    /applicable_charge_type is null\s*or applicable_charge_type = \$3/,
  )
  assert.match(advance, /applicableChargeType: chargeType/)
  assert.match(advance, /applicableChargeType === targetChargeType/)
})

test('enforces payment and allocation charge types in the database', async () => {
  const migration = await readSource(
    '../supabase/migrations/20260813174215_cam_dg_payment_isolation.sql',
  )

  assert.match(migration, /add column if not exists charge_type text/)
  assert.match(migration, /create trigger payments_require_charge_type/)
  assert.match(migration, /create trigger payment_allocations_charge_type_guard/)
  assert.match(migration, /due_charge_type is distinct from payment_charge_type/)
})

test('shows and filters CAM and DG payment types on the payments page', async () => {
  const api = await readSource('../server/api/payments/index.get.ts')
  const page = await readSource('../pages/admin/payments/index.vue')

  assert.match(api, /p\.charge_type::text as "chargeType"/)
  assert.match(api, /conditions\.push\(`p\.charge_type = \$\$\{params\.length\}`\)/)
  assert.match(page, /field="chargeType" header="Payment type"/)
  assert.match(page, /v-model="query\.chargeType"/)
})

test('keeps CAM coverage records separate from payment rows and totals', async () => {
  const api = await readSource('../server/api/payments/index.get.ts')
  const page = await readSource('../pages/admin/payments/index.vue')

  assert.match(api, /'cac\.amount is not null'/)
  assert.match(api, /'cac\.amount > 0'/)
  assert.match(api, /createPaginatedResult\(rows\.rows, paymentTotal, pagination\)/)
  assert.match(api, /camAdvanceMatches: camAdvanceRows/)
  assert.doesNotMatch(api, /items:\s*\[\.\.\.rows\.rows,\s*\.\.\.camAdvanceRows\]/)
  assert.match(page, /const camAdvanceMatches = computed/)
  assert.match(page, /<h2>CAM advances<\/h2>/)
  assert.match(page, /v-if="camAdvanceMatches\.length > 0"/)
})
