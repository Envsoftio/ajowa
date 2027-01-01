import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import {
  buildUpiPaymentPayload,
  getConfiguredChargeItems,
  materializeChargeBreakdown,
} from '../server/utils/billing.ts'
import { resolveBillPdfAmountAllocation } from '../server/utils/dg-bill-amounts.ts'
import { getPreviousDgOutstandingByDueId } from '../server/utils/dg-outstanding.ts'
import {
  getPaymentPolicy,
  previewPaymentAllocationWithClient,
} from '../server/utils/payments.ts'
import { getDgPaymentSelection } from '../shared/dg-balance.ts'

// Load the actual API helpers without starting Nuxt or opening a real database.
async function loadMeterApi() {
  globalThis.defineEventHandler = (handler) => handler
  try {
    const read =
      await import('../server/api/admin/billing/periods/[id]/variable-charges.get.ts')
    const write =
      await import('../server/api/admin/billing/periods/[id]/variable-charges.put.ts')
    return { ...read, ...write }
  } finally {
    delete globalThis.defineEventHandler
  }
}

const {
  loadVariableChargeEntries,
  normalizeVariableChargeEntry,
  buildVariableChargeBreakdown,
  buildVariableChargeConfig,
} = await loadMeterApi()

const config = {
  chargeType: 'DG_SET',
  source: 'MONTHLY_DG_METER_CHARGE',
  chargeLabel: 'Power Back Up Charges',
  electricityType: 'POWER BACK UP',
}

test('DG payment links use the issued due and the form replaces stale amounts with its live balance', async () => {
  const entry = await readFile(
    new URL('../components/billing/CycleChargeEntry.vue', import.meta.url),
    'utf8',
  )
  const route = entry.slice(
    entry.indexOf('const getRecordPaymentRoute'),
    entry.indexOf(
      'const amount = props.camRunFlow',
      entry.indexOf('const getRecordPaymentRoute'),
    ),
  )
  assert.match(route, /dueId: entry\.payableDueId/)
  assert.match(route, /chargeType: 'DG_SET'/)
  assert.doesNotMatch(route, /amount:/)

  const payment = await readFile(
    new URL('../pages/admin/payments/new.vue', import.meta.url),
    'utf8',
  )
  assert.match(payment, /getDgPaymentSelection\(matchingDue\)/)
  assert.match(
    payment,
    /if \(!isOfflineReplacement \|\| !form\.amount\)\s*\{\s*form\.amount = selection\.amount > 0 \? String\(selection\.amount\) : ''/,
  )
})

test('DG save and generation agree for direct units, meter differences and exact products', () => {
  for (const [input, units, amount] of [
    [{ consumedUnits: 10.001 }, 10.001, 291],
    [{ consumedUnits: 0.004 }, 0.004, 1],
    [{ openingReading: 12.345, closingReading: 22.346 }, 10.001, 291],
    [{ openingReading: 1.001, closingReading: 1.001 }, 0, 0],
    [{ consumedUnits: 10, ratePerUnit: 29.00001 }, 10, 291],
    [{ consumedUnits: 1000, ratePerUnit: 4.03 }, 1000, 4030],
  ]) {
    const entry = normalizeVariableChargeEntry(
      { flatId: randomUUID(), ratePerUnit: 29, ...input },
      config,
      'DG Set',
    )
    assert.equal(entry.consumedUnits, units)
    assert.equal(entry.amount, amount)
    const [generated] = materializeChargeBreakdown(
      buildVariableChargeBreakdown(entry, config),
    )
    assert.equal(generated.amount, amount)
  }
})

test('legacy save requests can identify DG by source or label, with explicit charge types taking priority', () => {
  for (const hint of [
    { source: config.source },
    { chargeLabel: config.chargeLabel },
    { chargeName: 'DG Set' },
  ]) {
    const body = { chargeName: 'Meter', ...hint, entries: [] }
    const entry = {
      flatId: randomUUID(),
      consumedUnits: 10.01,
      ratePerUnit: 29,
    }
    const dg = buildVariableChargeConfig(body)
    const other = buildVariableChargeConfig({ ...body, chargeType: 'OTHER' })
    assert.equal(
      normalizeVariableChargeEntry(entry, dg, body.chargeName).amount,
      291,
    )
    assert.equal(
      normalizeVariableChargeEntry(entry, other, body.chargeName).amount,
      290.29,
    )
  }
})

test('DG reload and payment follow the issued bill even if the saved reading differs', async (t) => {
  const db = new PGlite()
  t.after(() => db.close())
  const society = randomUUID()
  const period = randomUUID()
  const flat = randomUUID()
  const legacy = {
    label: 'Monthly reading',
    amount: 290.29,
    consumedUnits: 10.01,
    ratePerUnit: 29,
    interestAmount: 3,
  }
  await db.exec(`
    create table blocks(id uuid, name text, sort_order int);
    create table flats(id uuid, society_id uuid, block_id uuid, flat_number text,
      unit_type text, area_sq_ft numeric, is_active boolean, floor_label text, cam_advance_updated_at timestamp);
    create table billing_periods(id uuid, society_id uuid, charge_type text, start_date date, end_date date, label text);
    create table society_profile(id uuid, settings jsonb);
    create table payments(id uuid, payment_date date, status text);
    create table payment_allocations(maintenance_due_id uuid, payment_id uuid, allocated_amount numeric);
    create table cam_advance_coverages(id uuid, society_id uuid, flat_id uuid,
      covered_from date, covered_until date, amount numeric, source text, reference text,
      notes text, created_at timestamp, updated_at timestamp, is_active boolean);
    create table maintenance_charges(society_id uuid, billing_period_id uuid, flat_id uuid,
      scope text, charge_name text, is_active boolean, amount numeric, rate_per_sq_ft numeric, charge_breakdown jsonb);
    create type due_status as enum ('DRAFT','OPEN','OVERDUE','PARTIALLY_PAID','PAID','WAIVED','CANCELLED');
    create table maintenance_dues (
      id uuid primary key default gen_random_uuid(), society_id uuid, billing_period_id uuid,
      flat_id uuid, status due_status, base_amount numeric, late_fee_amount numeric,
      waived_amount numeric, paid_amount numeric, total_amount numeric, balance_amount numeric,
      charge_breakdown jsonb, due_date date, generated_at date, origin text default 'GENERATED_BILL',
      cam_payment_arrangement_id uuid, late_fee_starts_on date, manual_late_fee_starts_on date,
      created_at timestamp default now(), unique (billing_period_id, flat_id)
    );
    insert into blocks values(gen_random_uuid(), 'Tower', 1);
  `)
  await db.query(
    "insert into flats select $1,$2,id,'202','standard',2210,true,'2' from blocks",
    [flat, society],
  )
  await db.query(
    "insert into billing_periods values($1,$2,'DG_SET','2027-01-01','2027-01-31','January')",
    [period, society],
  )
  await db.query(
    `insert into maintenance_charges values($1,$2,$3,'FLAT','DG Set',true,290.29,null,$4)`,
    [society, period, flat, JSON.stringify([legacy])],
  )
  const reload = async () =>
    (await loadVariableChargeEntries(db, society, period, 'DG Set'))[0]
  const preview = await reload()
  assert.equal(preview.amount, 291)
  assert.equal(preview.interestAmount, 0)
  assert.equal(preview.payableDueId, null)

  const source = await readFile(
    new URL('../server/api/admin/billing/dues/index.post.ts', import.meta.url),
    'utf8',
  )
  const insert = source
    .split('`')
    .find((part) => part.includes('insert into maintenance_dues ('))
  const [line] = materializeChargeBreakdown(
    getConfiguredChargeItems({
      charge_name: 'DG Set',
      charge_breakdown: [legacy],
      amount: '290.29',
      rate_per_sq_ft: null,
      calculation_method: 'FIXED',
    }),
  )
  assert.equal(line.chargeType, 'DG_SET')
  assert.equal(line.amount, preview.amount)
  const payload = [
    {
      flat_id: flat,
      base_amount: line.amount,
      total_amount: line.amount,
      status: 'OPEN',
      charge_breakdown: [line],
    },
  ]
  const issueBill = () =>
    db.query(insert, [
      society,
      period,
      '2027-02-10',
      '2027-02-01',
      JSON.stringify(payload),
    ])
  const result = await issueBill()
  const id = result.rows[0].id
  const issued = await reload()
  assert.equal(issued.amount, 291)
  assert.equal(issued.payableDueId, id)
  const paymentDue = async () => {
    const { rows } = await db.query(
      `select id, status, flat_id as "flatId", balance_amount::float8 as "balanceAmount"
      from maintenance_dues where id=$1`,
      [issued.payableDueId],
    )
    return {
      ...rows[0],
      billingPeriodChargeType: 'DG_SET',
      billingPeriodStartDate: '2027-01-01',
    }
  }
  const unpaid = await paymentDue()
  const allocate = (selection) =>
    previewPaymentAllocationWithClient(db, {
      flatId: flat,
      chargeType: 'DG_SET',
      allocationMode: 'SELECTED_PERIODS',
      selectedDueIds: selection.dueIds,
      amount: selection.amount,
      asOfDate: '2027-02-01',
    })
  const initial = getDgPaymentSelection(unpaid)
  const qrAmount = (amount) => {
    const payload = buildUpiPaymentPayload(
      { upi_id: 'test@example', society_name: 'Test' },
      amount,
      'DG-001',
    )
    return new URL(payload).searchParams.get('am')
  }
  assert.deepEqual(initial, { dueIds: [id], amount: 291 })
  assert.equal(qrAmount(issued.amount), '291.00')
  assert.equal((await allocate(initial)).allocatedAmount, 291)

  await db.exec(
    "update maintenance_dues set paid_amount=20.25, balance_amount=270.75, status='PARTIALLY_PAID'",
  )
  for (const [month, type, origin, amount] of [
    ['2026-11-01', 'DG_SET', 'DG_OPENING_BALANCE', 7.25],
    ['2026-12-01', 'DG_SET', 'GENERATED_BILL', 12.5],
    ['2026-12-01', 'CAM', 'GENERATED_BILL', 200],
    ['2027-02-01', 'DG_SET', 'GENERATED_BILL', 300],
  ]) {
    const otherPeriod = randomUUID()
    await db.query(
      `insert into billing_periods values($1,$2,$3,$4::date, $4::date + 27,'Other')`,
      [otherPeriod, society, type, month],
    )
    await db.query(
      `insert into maintenance_dues(society_id,billing_period_id,flat_id,origin,status,
      base_amount,balance_amount,total_amount,paid_amount,waived_amount,late_fee_amount,due_date,charge_breakdown)
      values($1,$2,$3,$4,'OPEN',$5,$5,$5,0,0,0,'2027-02-10','[]')`,
      [society, otherPeriod, flat, origin, amount],
    )
  }
  const prior = await getPreviousDgOutstandingByDueId(
    db,
    society,
    [id],
    '2027-02-01',
    await getPaymentPolicy(db, society),
  )
  const current = await paymentDue()
  current.previousDgBalanceAmount = prior.get(id).amount
  assert.equal(current.previousDgBalanceAmount, 19.75)
  const selection = getDgPaymentSelection(current)
  const pdf = resolveBillPdfAmountAllocation({
    hasDgSection: true,
    maintenanceSectionTotal: null,
    mixedDgComponentAmount: line.amount,
    currentDueBalanceAmount: current.balanceAmount,
    previousOutstandingAmount: current.previousDgBalanceAmount,
  })
  assert.deepEqual(selection, { dueIds: [id], amount: 290.5 })
  assert.equal(selection.amount, pdf.totalPayable)
  assert.equal(qrAmount(pdf.totalPayable), '290.50')
  const allocation = await allocate(selection)
  assert.equal(allocation.totalDue, pdf.totalPayable)
  assert.equal(allocation.allocatedAmount, pdf.totalPayable)
  assert.equal(allocation.advanceAmount, 0)
  assert.deepEqual(
    allocation.lines.map((line) => line.allocatedAmount),
    [7.25, 12.5, 270.75],
  )
  assert.equal((await reload()).amount, 291)

  // An older fractional invoice must also survive a newer rounded charge configuration.
  await db.query(
    "update maintenance_dues set status='PAID',paid_amount=total_amount,balance_amount=0 where id<>$1",
    [id],
  )
  await db.exec('update maintenance_charges set amount=291')
  await db.query(
    `update maintenance_dues set base_amount=290.29,total_amount=290.29,paid_amount=0,
      balance_amount=290.29,status='OPEN' where id=$1`,
    [id],
  )
  assert.equal((await issueBill()).rows.length, 0)
  assert.equal((await reload()).amount, 290.29)
  assert.equal(getDgPaymentSelection(await paymentDue()).amount, 290.29)
  await db.query(
    `update maintenance_dues set paid_amount=290.29,balance_amount=0,status='PAID' where id=$1`,
    [id],
  )
  assert.equal((await issueBill()).rows.length, 0)
  const historic = await reload()
  assert.equal(historic.amount, 290.29)
  assert.equal(historic.payableDueId, null)
  assert.deepEqual(getDgPaymentSelection(await paymentDue()), {
    dueIds: [],
    amount: 0,
  })
})
