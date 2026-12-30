import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { materializeChargeBreakdown } from '../server/utils/billing.ts'

// Exercise the actual write statements, including a stale client sending issued IDs.
async function billingStatement(endpoint, marker) {
  const source = await readFile(
    new URL(`../server/api/admin/billing/dues/${endpoint}.post.ts`, import.meta.url),
    'utf8',
  )
  const sql = source.split('`').find((part) => part.includes(marker))
  assert.ok(sql, `Missing SQL statement for ${marker}`)
  return sql
}

test('CAM generation retries and draft recomputation preserve every issued invoice', async (t) => {
  const db = new PGlite()
  t.after(() => db.close())
  const society = randomUUID()
  const period = randomUUID()
  const statuses = ['OPEN', 'OVERDUE', 'PARTIALLY_PAID', 'PAID', 'WAIVED', 'CANCELLED', 'DRAFT']
  const flats = statuses.map(() => randomUUID())
  await db.exec(`
    create type due_status as enum ('OPEN','OVERDUE','PARTIALLY_PAID','PAID','WAIVED','CANCELLED','DRAFT');
    create table maintenance_dues (
      id uuid primary key default gen_random_uuid(), society_id uuid, billing_period_id uuid,
      flat_id uuid, status due_status, base_amount numeric, late_fee_amount numeric,
      waived_amount numeric, paid_amount numeric, total_amount numeric, balance_amount numeric,
      charge_breakdown jsonb, due_date date, generated_at date, updated_at timestamptz,
      cam_payment_arrangement_id uuid, late_fee_starts_on date,
      unique (billing_period_id, flat_id)
    );
  `)
  for (const [i, status] of statuses.entries()) {
    const paid = status === 'PAID' ? 21548 : status === 'PARTIALLY_PAID' ? 7183 : 0
    const waived = status === 'WAIVED' ? 21548 : 0
    await db.query(
      `insert into maintenance_dues (society_id, billing_period_id, flat_id, status, base_amount,
         paid_amount, waived_amount, total_amount, balance_amount, charge_breakdown)
       values ($1, $2, $3, $4, 21548, $5, $6, $7, $8, '[{"amount":21548}]')`,
      [society, period, flats[i], status, paid, waived, 21548 - waived, 21548 - paid - waived],
    )
  }

  const issued = async () =>
    (await db.query("select * from maintenance_dues where status <> 'DRAFT' order by id")).rows
  const before = await issued()
  const charge = materializeChargeBreakdown(
    [{ label: 'CAM', calculationMethod: 'AREA_RATE', amount: 3.25 }],
    2210,
    { cycleMultiplier: 3 },
  )
  const amounts = {
    base_amount: charge[0].amount,
    total_amount: charge[0].amount,
    balance_amount: charge[0].amount,
    late_fee_amount: 0,
    charge_breakdown: charge,
  }
  const insert = await billingStatement('index', 'insert into maintenance_dues (')
  const freshFlat = randomUUID()
  const batch = [...flats, freshFlat].map((flat_id) => ({ flat_id, status: 'OPEN', ...amounts }))
  const generate = () =>
    db.query(insert, [society, period, '2027-01-10', '2027-01-01', JSON.stringify(batch)])
  assert.deepEqual((await generate()).rows.map((row) => row.flat_id), [freshFlat])
  assert.equal((await generate()).rows.length, 0)
  const rows = (await db.query('select * from maintenance_dues')).rows
  assert.equal(Number(rows.find((row) => row.flat_id === freshFlat).base_amount), 21549)

  const update = await billingStatement('recompute-cam', 'update maintenance_dues md')
  const payload = rows.map(({ id }) => ({ due_id: id, ...amounts }))
  const result = await db.query(update, [JSON.stringify(payload), society, period])
  assert.equal(result.affectedRows, 1)
  const drafts = (await db.query("select base_amount from maintenance_dues where status = 'DRAFT'")).rows
  assert.deepEqual(drafts, [{ base_amount: '21549' }])
  assert.deepEqual((await issued()).filter((row) => row.flat_id !== freshFlat), before)
})
