import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import {
  camImportLimit,
  camMethods,
  type CamImport,
  type CamTemplate,
  type CamReview,
  type CamPeriod,
} from '../../shared/cam-payment-import'
import {
  buildMaintenanceBillNumber,
  getVerifiedDuePaymentEvents,
  todayDate,
} from './billing'
import { computePaymentDue, getPaymentPolicy, type DueRow } from './payments'
import { AppError } from './errors'
import { camAdvanceCoverageExistsSql } from './cam-advance'
import { splitMaintenanceReceipt } from './finance'
import { postCamBatch, type CamPosting } from './cam-payment-posting'

type Actor = {
  societyId: string
  userId: string
  secret: string
  societyCode: string
}
type Bill = DueRow & {
  flat: string
  resident: string | null
  payer_id: string | null
  invoice_sequence_number: string
  society_code: string
  version: string
  covered: boolean
  overlaps: boolean
  late_fee_waived_amount: string
  pending: boolean
  allocated: string
}
const conflict = (message: string) =>
  new AppError({ code: 'CONFLICT', statusCode: 409, message })
const sign = (key: string, purpose: string, data: unknown) =>
  createHmac('sha256', key)
    .update('cam-import-v1:' + purpose + ':' + JSON.stringify(data))
    .digest('hex')
const matches = (value: string, expected: string) =>
  /^[0-9a-f]{64}$/.test(value) &&
  timingSafeEqual(Buffer.from(value), Buffer.from(expected))
const cents = (value: number) => Math.round(value * 100)
const scope = `bp.society_id=$1 and bp.charge_type='CAM' and not bp.is_locked
  and md.society_id=bp.society_id and md.status in ('OPEN','PARTIALLY_PAID','OVERDUE')`

export async function listCamPeriods(client: PoolClient, societyId: string) {
  return (
    await client.query<CamPeriod>(
      `
    select bp.id,bp.label,bp.start_date::text as start,bp.end_date::text as "end",count(*)::int as count
    from billing_periods bp join maintenance_dues md on md.billing_period_id=bp.id
    where ${scope} group by bp.id order by bp.start_date desc,bp.end_date desc
  `,
      [societyId],
    )
  ).rows
}

async function loadBills(
  client: PoolClient,
  actor: Actor,
  periodId: string,
  asOf: string,
  ids?: string[],
  lock = false,
) {
  const policy = await getPaymentPolicy(client, actor.societyId)
  const bills = await client.query<Bill>(
    `
    select md.id,md.society_id,md.billing_period_id,bp.label as billing_period_label,
      bp.charge_type as billing_period_charge_type,bp.start_date::text as billing_period_start_date,
      bp.end_date::text as billing_period_end_date,md.flat_id,md.due_date::text,
      md.late_fee_starts_on::text,md.manual_late_fee_starts_on::text,md.base_amount::text,
      md.waived_amount::text,md.paid_amount::text,md.status,md.charge_breakdown,
      md.late_fee_amount::text,md.late_fee_waived_amount::text,md.total_amount::text,md.balance_amount::text,
      ${camAdvanceCoverageExistsSql()} as covered,
      exists(select 1 from maintenance_dues other join billing_periods other_bp on other_bp.id=other.billing_period_id
        where other.flat_id=f.id and other.society_id=bp.society_id and other.id<>md.id
          and other.status not in ('DRAFT','CANCELLED') and other_bp.charge_type='CAM'
          and other_bp.start_date<=bp.end_date and other_bp.end_date>=bp.start_date) as overlaps,
      md.invoice_sequence_number::text,md.updated_at::text as version,sp.code as society_code,
      trim(concat_ws(' ',b.name,f.flat_number)) as flat,contact.payer_id,contact.resident,
      (select coalesce(sum(pa.allocated_amount),0)::text from payment_allocations pa
        where pa.maintenance_due_id=md.id) as allocated,
      exists(select 1 from payments p join payment_gateway_attempts a on a.payment_id=p.id
        where p.society_id=bp.society_id and p.received_for_flat_id=f.id and p.charge_type='CAM'
          and p.status<>'VERIFIED' and (a.status in ('CREATED','INITIATING','INITIATED','PENDING_VERIFICATION','GATEWAY_SUCCESS','MANUAL_REVIEW')
          or a.authoritative_gateway_success_at is not null)) as pending
    from billing_periods bp join maintenance_dues md on md.billing_period_id=bp.id
    join society_profile sp on sp.id=bp.society_id
    join flats f on f.id=md.flat_id and f.society_id=bp.society_id and f.is_active
    join blocks b on b.id=f.block_id and b.society_id=bp.society_id
    left join lateral (
      select u.id as payer_id,trim(u.full_name) as resident from flat_residents fr
      join users u on u.id=fr.user_id and u.society_id=f.society_id and u.is_active and u.deleted_at is null
      where fr.flat_id=f.id and fr.is_active and fr.is_billing_contact
        and (fr.ended_at is null or fr.ended_at>now())
      ${lock ? 'for share of fr,u' : ''}
    ) contact on true
    where ${scope} and bp.id=$2 and ($3::uuid[] is null or md.id=any($3::uuid[]))
    order by md.id ${lock ? 'for update of md for share of bp,f,sp,b' : ''}
  `,
    [actor.societyId, periodId, ids ?? null],
  )
  const events = await getVerifiedDuePaymentEvents(
    client,
    bills.rows.map((b) => b.id),
  )
  return new Map(
    bills.rows.map((bill) => {
      const paymentEvents = events.get(bill.id) ?? []
      const compute = (date: string, amount = 0) =>
        computePaymentDue(
          { ...bill, paymentEvents },
          amount,
          date,
          policy.graceDays,
          policy.lateFeePerDay,
          policy,
        )
      const invoice = buildMaintenanceBillNumber(
        { ...bill, period_start_date: bill.billing_period_start_date },
        'CAM',
      )
      const identity = {
        dueId: bill.id,
        invoice,
        flat: bill.flat,
        resident: bill.resident || 'No active billing contact',
        balance: compute(asOf).balanceAmount,
      }
      const signature = sign(actor.secret, 'bill', [
        actor.societyId,
        periodId,
        asOf,
        identity,
        bill.version,
        bill.flat_id,
        bill.payer_id,
        bill.billing_period_start_date,
        bill.billing_period_end_date,
        bill.paid_amount,
        paymentEvents,
        policy,
      ])
      return [
        bill.id,
        { bill, compute, paymentEvents, template: { ...identity, signature } },
      ]
    }),
  )
}

export async function getCamTemplate(
  client: PoolClient,
  actor: Actor,
  periodId: string,
): Promise<CamTemplate> {
  const asOf = todayDate()
  const period = (await listCamPeriods(client, actor.societyId)).find(
    (item) => item.id === periodId,
  )
  if (!period) throw conflict('Choose an unlocked CAM period with open bills.')
  if (period.count > camImportLimit)
    throw conflict(`This period exceeds the ${camImportLimit} invoice limit.`)
  const bills = Array.from(
    (await loadBills(client, actor, periodId, asOf)).values(),
    (item) => item.template,
  ).sort((a, b) => a.flat.localeCompare(b.flat, 'en-IN', { numeric: true }))
  if (!bills.length) throw conflict('No open CAM bills found for active flats.')
  return { period, asOf, bills }
}

function duplicates(values: string[]) {
  const seen = new Set<string>()
  const repeated = new Set<string>()
  for (const v of values) {
    if (seen.has(v)) repeated.add(v)
    seen.add(v)
  }
  return repeated
}

async function review(
  client: PoolClient,
  actor: Actor,
  input: CamImport,
): Promise<CamReview> {
  const { periodId, accountId, rows, confirmation, asOf } = input
  const lock = Boolean(confirmation)
  const today = todayDate()
  if (asOf > today) throw conflict('Invalid template date.')
  const ids = rows
    .map((r) => r.dueId)
    .filter((id) => z.string().uuid().safeParse(id).success)
  const bills = await loadBills(client, actor, periodId, asOf, ids, lock)
  const account = (
    await client.query<{
      id: string
      account_head_id: string
      version: string
    }>(
      `
    select ba.id,ba.account_head_id,ba.updated_at::text as version from society_bank_accounts ba
    join account_heads ah on ah.id=ba.account_head_id and ah.is_active and (ah.society_id=$1 or ah.society_id is null)
    where ba.id=$2 and ba.society_id=$1 and ba.is_active ${lock ? 'for share of ba,ah' : ''}
  `,
      [actor.societyId, accountId],
    )
  ).rows[0]
  if (!account)
    throw conflict(
      'Select an active deposit account linked to an active ledger account.',
    )
  const refs = rows.map((r) => r.reference.trim().toLowerCase())
  const repeatedRefs = duplicates(refs)
  const repeatedBills = duplicates(rows.map((r) => r.dueId))
  const repeatedRows = duplicates(rows.map((r) => String(r.row)))
  const existing = await client.query<{ ref: string }>(
    `
    select lower(trim(ref)) as ref from payments p
    cross join lateral unnest(array[p.utr_reference,p.bank_reference,p.gateway_payment_id,
      p.allocation_snapshot#>>'{cheque,chequeNumber}']) ref
    where p.society_id=$1 and lower(trim(ref))=any($2::text[])
  `,
    [actor.societyId, refs],
  )
  const used = new Set(existing.rows.map((r) => r.ref))
  const closed = (
    await client.query<{ start: string; end: string }>(
      `
    select start_date::text as start,end_date::text as "end" from financial_period_close
    where society_id=$1 and not is_reopened
  `,
      [actor.societyId],
    )
  ).rows
  const prior = (
    await client.query<{
      id: string
      date: string
      amount: string
      mode: string
      fee: string
    }>(
      `
    select pa.maintenance_due_id as id,p.payment_date::text as date,pa.allocated_amount::text as amount,p.mode,
      least(pa.allocated_amount,pa.late_fee_component)::text as fee
    from payment_allocations pa join payments p on p.id=pa.payment_id
    where pa.maintenance_due_id=any($1::uuid[]) and p.status='VERIFIED' and p.society_id=$2
  `,
      [Array.from(bills.keys()), actor.societyId],
    )
  ).rows
  const seenPayments = new Set(
    prior.map((p) => [p.id, p.date, Number(p.amount), p.mode].join('|')),
  )
  const creditedFee = new Map<string, number>()
  for (const p of prior) {
    creditedFee.set(p.id, (creditedFee.get(p.id) ?? 0) + cents(Number(p.fee)))
  }
  const postings: CamPosting[] = []
  let totalCents = 0
  const checked = rows.map((r) => {
    const errors: string[] = []
    const target = bills.get(r.dueId)
    const amount = Number(r.amount)
    const validAmount = /^\d{1,8}(?:\.\d{1,2})?$/.test(r.amount) && amount > 0
    const validDate =
      z.string().date().safeParse(r.date).success && r.date <= today
    const mode = ['CASH', 'UPI', 'CHEQUE'].includes(r.method)
      ? r.method
      : 'BANK_TRANSFER'
    const reference = r.reference.trim()
    if (!validAmount)
      errors.push('Enter a positive rupee amount with at most two decimals.')
    if (!validDate)
      errors.push('Enter a valid payment date up to today (YYYY-MM-DD).')
    if (closed.some((c) => c.start <= r.date && r.date <= c.end))
      errors.push('The accounting period is closed.')
    if (!z.enum(camMethods).safeParse(r.method).success)
      errors.push('Choose a payment method from the list.')
    if (!/^[A-Za-z0-9][A-Za-z0-9./_-]{0,119}$/.test(reference))
      errors.push(
        'Enter a unique office receipt, bank reference or cheque number without spaces.',
      )
    if (repeatedRefs.has(reference.toLowerCase()))
      errors.push('Repeated reference in this file.')
    if (used.has(reference.toLowerCase()))
      errors.push('Reference already recorded.')
    if (repeatedBills.has(r.dueId) || repeatedRows.has(String(r.row)))
      errors.push('Duplicate invoice or row.')
    if (seenPayments.has([r.dueId, r.date, amount, mode].join('|')))
      errors.push(
        'A payment with this amount, date and mode already exists on this invoice.',
      )
    if (mode === 'CHEQUE') {
      if (
        !r.bank.trim() ||
        r.bank.length > 160 ||
        !z.string().date().safeParse(r.chequeDate).success ||
        r.chequeDate > r.date
      )
        errors.push(
          'Enter the cheque bank and a cheque date on or before payment.',
        )
    } else if (r.bank || r.chequeDate)
      errors.push('Clear the cheque fields for this method.')
    if (r.notes.length > 1000) errors.push('Notes exceed 1,000 characters.')
    const result: CamReview['rows'][number] = {
      ...r,
      errors,
      before: null,
      after: null,
      lateFee: null,
    }
    if (!target) {
      errors.push(
        'No matching open CAM invoice in this period. Check for a settled bill or locked period.',
      )
      return result
    }
    const { bill, template, compute, paymentEvents } = target
    if (
      !matches(r.signature, template.signature) ||
      r.invoice !== template.invoice ||
      r.flat !== template.flat ||
      r.resident !== template.resident ||
      r.balance !== String(template.balance)
    )
      errors.push('Bill or payer changed. Download a fresh template.')
    if (!bill.payer_id || !bill.resident)
      errors.push('Assign an active billing contact first.')
    if (bill.covered)
      errors.push(
        'Active CAM coverage already covers this period. Reconcile it first.',
      )
    if (bill.overlaps)
      errors.push(
        'Another CAM invoice overlaps these dates for this flat. Review manually.',
      )
    if (bill.pending)
      errors.push('Resolve the pending online CAM payment for this flat first.')
    if (
      cents(Number(bill.paid_amount)) !== cents(Number(bill.allocated)) ||
      paymentEvents.reduce((sum, e) => sum + cents(e.amount), 0) !==
        cents(Number(bill.paid_amount))
    )
      errors.push(
        'Recorded payments and invoice totals disagree. Reconcile this invoice first.',
      )
    if (r.date < bill.billing_period_start_date)
      errors.push('Payment predates the selected CAM period.')
    if (paymentEvents.some((e) => e.paymentDate > r.date))
      errors.push('A later payment is already recorded. Review manually.')
    if (!validDate || !validAmount || errors.length || !bill.payer_id)
      return result
    const before = compute(r.date)
    const after = compute(r.date, amount)
    result.before = before.balanceAmount
    // The due stores cumulative fees. The receipt can only recognize the unpaid,
    // unwaived portion once, even when a flat pays in several installments.
    const outstandingFee =
      cents(after.lateFeeAmount) -
      cents(Number(bill.late_fee_waived_amount)) -
      (creditedFee.get(bill.id) ?? 0)
    if (outstandingFee < 0) {
      errors.push(
        'Prior fee payments or waivers exceed fees on this date. Reconcile manually.',
      )
      return result
    }
    if (
      cents(amount) > cents(before.balanceAmount) ||
      cents(Number(bill.paid_amount)) + cents(amount) > cents(after.totalAmount)
    ) {
      const maximum = Math.min(
        before.balanceAmount,
        after.totalAmount - Number(bill.paid_amount),
      )
      errors.push(
        `Amount exceeds ₹${Math.max(0, maximum).toFixed(2)} after recalculating fees on the payment date. Advances are disabled.`,
      )
      return result
    }
    result.after = after.balanceAmount
    totalCents += cents(amount)
    const split = splitMaintenanceReceipt(amount, outstandingFee / 100, 0)
    result.lateFee = split.lateFee
    postings.push({
      row: r.row,
      due: bill.id,
      flat: bill.flat_id,
      payer: bill.payer_id,
      amount,
      date: r.date,
      mode,
      transfer: mode === 'BANK_TRANSFER' ? r.method : null,
      reference,
      notes: r.notes.trim() || null,
      total: after.totalAmount,
      fee: after.lateFeeAmount,
      balance: after.balanceAmount,
      status: after.status,
      income: split.maintenanceIncome,
      late: split.lateFee,
      snapshot: {
        chargeType: 'CAM',
        selectedDueIds: [bill.id],
        account: accountId,
        cheque:
          mode === 'CHEQUE'
            ? {
                chequeNumber: reference,
                chequeDate: r.chequeDate,
                bankName: r.bank,
              }
            : undefined,
        camImport: { row: r.row, periodId, invoice: r.invoice },
      },
    })
    return result
  })
  const token =
    postings.length === rows.length
      ? sign(actor.secret, 'confirm', [
          actor.societyId,
          actor.userId,
          periodId,
          account,
          asOf,
          checked,
          postings,
        ])
      : null
  const total = totalCents / 100
  if (!confirmation)
    return { rows: checked, token, total, receipts: [], batchId: null }
  if (!token || !matches(confirmation, token))
    throw conflict(
      'Payments or billing details changed. Review the file again. No payments were posted.',
    )
  const batchId = randomUUID()
  const receipts = await postCamBatch(client, {
    ...actor,
    periodId,
    accountHead: account.account_head_id,
    postings,
    batchId,
    total,
  })
  return { rows: checked, total, token: null, batchId, receipts }
}

export async function runCamImport(
  client: PoolClient,
  actor: Actor,
  input: CamImport,
) {
  await client.query(
    input.confirmation
      ? 'begin isolation level serializable'
      : 'begin isolation level repeatable read read only',
  )
  try {
    const result = await review(client, actor, input)
    await client.query('commit')
    return result
  } catch (error) {
    await client.query('rollback')
    if (['40001', '40P01', '23505'].includes((error as { code: string }).code))
      throw conflict(
        'Another payment or update conflicts with this import. Check receipts and review again.',
      )
    throw error
  }
}
