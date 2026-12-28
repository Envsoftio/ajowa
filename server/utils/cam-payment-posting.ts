import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { AppError } from './errors'
import {
  recomputeAccessForAffectedDuesWithClient,
  formatReceiptNumber,
} from './payments'
import { formatJournalVoucherNumber } from './finance'

export type CamPosting = {
  row: number
  due: string
  flat: string
  payer: string
  amount: number
  date: string
  mode: string
  transfer: string | null
  reference: string
  notes: string | null
  snapshot: Record<string, unknown>
  total: number
  fee: number
  balance: number
  status: string
  income: number
  late: number
}

// All statements run on the caller's transaction. Batch by operation so a quarter
// of receipts does not require a separate network round trip per flat per step.
export async function postCamBatch(
  client: PoolClient,
  input: {
    societyId: string
    userId: string
    periodId: string
    accountHead: string
    societyCode: string
    postings: CamPosting[]
    batchId: string
    total: number
  },
) {
  const { societyId, userId, periodId, accountHead, postings, batchId, total } =
    input
  const heads = await client.query<{ id: string; code: string }>(
    `
    select id,code from account_heads where (society_id=$1 or society_id is null)
    and code in ('INC-MAINT','INC-LATE-FEE','INC-LATEFEE') and is_active for share
  `,
    [societyId],
  )
  const find = (code: string) => heads.rows.find((h) => h.code === code)?.id
  const income = find('INC-MAINT')
  const late = find('INC-LATE-FEE') ?? find('INC-LATEFEE')
  if (
    (!income && postings.some((p) => p.income > 0)) ||
    (!late && postings.some((p) => p.late > 0))
  )
    throw new AppError({
      code: 'CONFLICT',
      statusCode: 409,
      message:
        'Configure the maintenance and late fee income accounts before posting.',
    })

  const year = new Date().getFullYear()
  const numbers = await client.query<{
    receipt: string
    voucher: string
    idx: number
  }>(
    `
    select idx::int, next_yearly_sequence('RECEIPT',$1)::text as receipt,
      next_yearly_sequence('JOURNAL_VOUCHER',yr)::text as voucher
    from unnest($2::int[]) with ordinality as years(yr,idx) order by idx
  `,
    [year, postings.map((p) => Number(p.date.slice(0, 4)))],
  )
  const entries = postings.map((p, i) => {
    const n = numbers.rows[i]!
    return {
      ...p,
      id: randomUUID(),
      journal: randomUUID(),
      receipt: formatReceiptNumber(input.societyCode, year, n.receipt),
      voucher: formatJournalVoucherNumber(
        Number(p.date.slice(0, 4)),
        n.voucher,
      ),
      snapshot: { ...p.snapshot, batchId },
    }
  })
  const data = JSON.stringify(entries)
  const batch = `jsonb_to_recordset($1::jsonb) as x(
    id uuid, due uuid, flat uuid, payer uuid, amount numeric, date date, mode payment_mode,
    transfer text, reference text, notes text, snapshot jsonb, receipt text, voucher text,
    journal uuid, total numeric, fee numeric, balance numeric, status due_status, income numeric, late numeric)`
  const check = (count: number | null) => {
    if (count !== entries.length)
      throw new AppError({
        code: 'CONFLICT',
        statusCode: 409,
        message: 'Invoice counts changed. The import was rolled back.',
      })
  }
  const payments = await client.query(
    `
    insert into payments(id,society_id,payer_user_id,received_for_flat_id,mode,status,payment_date,
      amount,allocation_mode,charge_type,allocation_snapshot,utr_reference,transfer_kind,notes,
      verified_by_user_id,verified_at,idempotency_key,receipt_number,receipt_file_path,receipt_generated_at)
    select x.id,$2,x.payer,x.flat,x.mode,'VERIFIED',x.date,x.amount,'SELECTED_PERIODS','CAM',
      x.snapshot,x.reference,x.transfer,x.notes,$3,now(),'cam-import:'||$2::uuid::text||':'||lower(x.reference),
      x.receipt,'receipts/'||x.receipt||'.pdf',now()
    from ${batch}
  `,
    [data, societyId, userId],
  )
  check(payments.rowCount)
  const allocations = await client.query(
    `
    insert into payment_allocations(payment_id,maintenance_due_id,allocated_amount,due_amount,late_fee_component,remaining_balance)
    select x.id,x.due,x.amount,x.total,x.late,x.balance from ${batch}
    join maintenance_dues md on md.id=x.due and md.flat_id=x.flat and md.society_id=$2 and md.billing_period_id=$3
    join billing_periods bp on bp.id=md.billing_period_id and bp.society_id=$2 and bp.charge_type='CAM' and not bp.is_locked
    where md.status in ('OPEN','PARTIALLY_PAID','OVERDUE') and x.amount>0 and x.balance>=0
      and md.paid_amount+x.amount+x.balance=x.total
  `,
    [data, societyId, periodId],
  )
  check(allocations.rowCount)
  const dues = await client.query(
    `
    update maintenance_dues md set paid_amount=md.paid_amount+x.amount,late_fee_amount=x.fee,
      total_amount=x.total,balance_amount=x.balance,status=x.status
    from ${batch} where md.id=x.due and md.flat_id=x.flat and md.society_id=$2 and md.billing_period_id=$3
  `,
    [data, societyId, periodId],
  )
  check(dues.rowCount)
  // Coverage is keyed by the exact maintenance due, never by overlapping dates.
  await client.query(
    `
    with updated as (
      update cam_advance_coverages c set is_active=(x.status='PAID'),covered_from=bp.start_date,
        covered_until=bp.end_date,updated_by_user_id=$4,notes='CAM invoice payment'
      from ${batch} join billing_periods bp on bp.id=$3 and bp.society_id=$2
      where c.society_id=$2 and c.flat_id=x.flat and c.source='PAYMENT'
        and c.reference='maintenance_due:'||x.due::text
      returning c.reference
    )
    insert into cam_advance_coverages(society_id,flat_id,covered_from,covered_until,source,reference,
      notes,created_by_user_id,updated_by_user_id)
    select $2,x.flat,bp.start_date,bp.end_date,'PAYMENT','maintenance_due:'||x.due::text,
      'CAM invoice payment',$4,$4
    from ${batch} join billing_periods bp on bp.id=$3 and bp.society_id=$2
    where x.status='PAID' and not exists(select 1 from updated where updated.reference='maintenance_due:'||x.due::text)
  `,
    [data, societyId, periodId, userId],
  )

  const journals = await client.query(
    `
    insert into journal_entries(id,society_id,voucher_number,payment_id,billing_period_id,entry_date,
      description,status,posted_by_user_id,posted_at)
    select x.journal,$2,x.voucher,x.id,$3,x.date,coalesce(x.notes,'Maintenance receipt'),'DRAFT',$4,now()
    from ${batch}
  `,
    [data, societyId, periodId, userId],
  )
  check(journals.rowCount)
  await client.query(
    `
    insert into journal_lines(journal_entry_id,line_no,account_head_id,line_type,amount,description)
    select x.journal,l.n,l.head,l.kind::journal_line_type,l.amount,l.label
    from ${batch} cross join lateral (values
      (1,$2::uuid,'DEBIT',x.amount,'Maintenance receipt deposited'),
      (2,$3::uuid,'CREDIT',x.income,'Maintenance income'),
      (case when x.income>0 then 3 else 2 end,$4::uuid,'CREDIT',x.late,'Late fee income')
    ) l(n,head,kind,amount,label) where l.amount>0
  `,
    [data, accountHead, income ?? null, late ?? null],
  )
  const posted = await client.query(
    `update journal_entries j set status='POSTED' from ${batch}
    where j.id=x.journal and j.payment_id=x.id and j.society_id=$2`,
    [data, societyId],
  )
  check(posted.rowCount)
  await recomputeAccessForAffectedDuesWithClient(
    client,
    postings.map((p) => ({ flatId: p.flat, billingPeriodId: periodId })),
  )
  const effects = await client.query(
    `
    insert into payment_effect_jobs(society_id,payment_id,job_type)
    select $2,x.id,e.job from ${batch} cross join (values ('RECEIPT_PDF'),('RECEIPT_NOTIFICATION')) e(job)
  `,
    [data, societyId],
  )
  // Reconcile persisted rows, including trigger effects, against the reviewed
  // invoices before committing. A balanced journal alone cannot prove scope.
  const verified = await client.query(
    `
    select x.id
    from ${batch}
    join payments p on p.id=x.id and p.society_id=$2 and p.charge_type='CAM'
      and p.status='VERIFIED' and p.received_for_flat_id=x.flat and p.payer_user_id=x.payer
      and p.amount=x.amount and p.payment_date=x.date and p.utr_reference=x.reference
    join payment_allocations pa on pa.payment_id=p.id and pa.maintenance_due_id=x.due
      and pa.allocated_amount=x.amount and pa.remaining_balance=x.balance
    join maintenance_dues md on md.id=pa.maintenance_due_id and md.society_id=$2
      and md.billing_period_id=$3 and md.flat_id=x.flat and md.status=x.status
      and md.balance_amount=x.balance and md.total_amount=x.total
      and md.paid_amount=x.total-x.balance and md.late_fee_amount=x.fee
    join billing_periods bp on bp.id=md.billing_period_id and bp.society_id=$2
      and bp.charge_type='CAM' and not bp.is_locked
    join journal_entries j on j.id=x.journal and j.payment_id=p.id and j.society_id=$2
      and j.billing_period_id=$3 and j.status='POSTED' and j.entry_date=x.date
    where not exists (select 1 from payment_allocations extra
                      where extra.payment_id=p.id and extra.maintenance_due_id<>x.due)
      and not exists (select 1 from resident_advance_credits c where c.source_payment_id=p.id)
      and (select sum(l.amount) from journal_lines l
           where l.journal_entry_id=j.id and l.line_type='DEBIT' and l.account_head_id=$4)=x.amount
  `,
    [data, societyId, periodId, accountHead],
  )
  if (
    verified.rows.length !== entries.length ||
    effects.rowCount !== entries.length * 2
  ) {
    throw new AppError({
      code: 'CONFLICT',
      statusCode: 409,
      message:
        'The posted records did not match the reviewed CAM invoices. The entire import was rolled back.',
    })
  }
  const receipts = entries.map((e) => ({
    row: e.row,
    id: e.id,
    number: e.receipt,
  }))
  await client.query(
    `
    insert into audit_events(society_id,module,event_key,action,actor_user_id,metadata)
    values($1,'PAYMENTS','cam.payments.imported','CREATED',$2,$3::jsonb)
  `,
    [societyId, userId, JSON.stringify({ batchId, periodId, total, receipts })],
  )
  return receipts
}
