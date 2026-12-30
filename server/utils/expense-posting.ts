import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import type { ExpensePeriod } from '../../shared/expense-import'
import { formatJournalVoucherNumber } from './finance'
import { claimExpenseInvoices } from './expense-invoices'
import { AppError } from './errors'

export type ExpensePosting = {
  num: number
  day: string
  title: string
  vendor: string
  invoice: string | null
  reference: string
  amount: number
  mode: string
  description: string
  category: string
  bank: string
  debit: string
  credit: string
  filename: string | null
  checksum: string | null
}

const incoming = `select * from jsonb_to_recordset($1::jsonb) as x(
  id uuid, num int, day date, title text, vendor text, invoice text, reference text, amount numeric,
  mode text, description text, category uuid, bank uuid, debit uuid, credit uuid,
  filename text, checksum text, voucher text)`

// Same posted expense, payment and balanced journal as createFinanceTransaction,
// in a fixed number of database round trips. All IDs are generated here.
export async function postExpenseBatch(
  client: PoolClient,
  actor: { societyId: string; userId: string },
  period: ExpensePeriod,
  postings: ExpensePosting[],
  files: string[],
  batchId: string,
  total: number,
) {
  const sequences = await client.query<{
    num: number
    year: number
    value: string
  }>(
    `
    select num,year,next_yearly_sequence('JOURNAL_VOUCHER',year)::text as value
    from (select num,extract(year from day)::int as year
      from jsonb_to_recordset($1::jsonb) as x(num int,day date) order by num) sorted`,
    [JSON.stringify(postings)],
  )
  const vouchers = new Map(
    sequences.rows.map((r) => [
      r.num,
      formatJournalVoucherNumber(r.year, r.value),
    ]),
  )
  const entries = postings.map((r) => ({
    ...r,
    id: randomUUID(),
    voucher: vouchers.get(r.num),
  }))
  const params = [JSON.stringify(entries), actor.societyId, actor.userId]
  await client.query(
    `
    with incoming as (${incoming}), expenses as (
      insert into transactions(id,society_id,transaction_type,category_id,bank_account_id,title,description,
        counterparty_name,voucher_number,transaction_date,amount,status,created_by_user_id,approved_by_user_id,approved_at,posted_at)
      select id,$2,'EXPENSE',category,bank,title,description,vendor,invoice,day,amount,'POSTED',$3,$3,now(),now()
      from incoming where day between $4::date and $5::date returning *
    ), paid as (
      insert into expense_payments(society_id,transaction_id,bank_account_id,payment_date,amount,mode,reference_number,created_by_user_id)
      select t.society_id,t.id,t.bank_account_id,t.transaction_date,t.amount,x.mode,x.reference,$3
      from expenses t join incoming x on x.id=t.id returning *
    ), journals as (
      insert into journal_entries(society_id,voucher_number,transaction_id,expense_payment_id,entry_date,description,status,posted_by_user_id,posted_at)
      select p.society_id,x.voucher,x.id,p.id,p.payment_date,x.description,'POSTED',$3,now()
      from paid p join incoming x on x.id=p.transaction_id returning id,transaction_id
    )
    insert into journal_lines(journal_entry_id,line_no,account_head_id,line_type,amount,description)
    select j.id,l.num,l.head,l.kind::journal_line_type,x.amount,x.description
    from journals j join incoming x on x.id=j.transaction_id
    cross join lateral (values (1,x.debit,'DEBIT'),(2,x.credit,'CREDIT')) l(num,head,kind)
  `,
    [...params, period.start, period.end],
  )

  await claimExpenseInvoices(client, actor, entries, files)
  const verified = await client.query(
    `
    with incoming as (${incoming})
    select x.id from incoming x join transactions t on t.id=x.id
    join expense_payments p on p.transaction_id=t.id and p.society_id=t.society_id
    join journal_entries j on j.transaction_id=t.id and j.expense_payment_id=p.id and j.society_id=t.society_id
    join journal_lines d on d.journal_entry_id=j.id and d.line_no=1 and d.line_type='DEBIT'
    join journal_lines c on c.journal_entry_id=j.id and c.line_no=2 and c.line_type='CREDIT'
    where t.society_id=$2 and t.transaction_type='EXPENSE' and t.status='POSTED' and j.status='POSTED'
      and t.billing_period_id is null and j.billing_period_id is null and j.voucher_number=x.voucher
      and t.transaction_date=x.day and p.payment_date=x.day and j.entry_date=x.day
      and t.amount=x.amount and p.amount=x.amount and d.amount=x.amount and c.amount=x.amount
      and t.title=x.title and t.counterparty_name=x.vendor and t.voucher_number is not distinct from x.invoice
      and t.description=x.description and j.description=x.description
      and t.category_id=x.category and t.bank_account_id=x.bank and p.bank_account_id=x.bank
      and d.account_head_id=x.debit and c.account_head_id=x.credit and p.mode=x.mode and p.reference_number=x.reference
      and (select count(*) from journal_lines where journal_entry_id=j.id)=2
      and (x.checksum is null or exists(select 1 from transaction_attachments a where a.transaction_id=t.id and a.checksum=x.checksum and a.file_name=x.filename))
  `,
    params.slice(0, 2),
  )
  if (verified.rows.length !== entries.length)
    throw new AppError({
      code: 'CONFLICT',
      statusCode: 409,
      message: 'Expense verification failed. No rows were posted.',
    })

  await client.query(
    `
    with incoming as (${incoming}), audit as (
      insert into audit_events(society_id,module,event_key,action,actor_user_id,metadata)
      values($2,'FINANCE','finance.expenses.imported','CREATED',$3,$4::jsonb) returning id
    )
    insert into audit_event_entities(audit_event_id,entity_table,entity_id,entity_label)
    select audit.id,'transactions',x.id,x.title from audit cross join incoming x
  `,
    [
      ...params,
      JSON.stringify({
        batchId,
        period,
        total,
        transactions: entries.map((e) => ({
          row: e.num,
          id: e.id,
          voucher: e.voucher,
          invoiceMissingAtImport: !e.checksum,
        })),
      }),
    ],
  )
  return new Map(entries.map((e) => [e.num, e.id]))
}
