import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import type {
  ExpensePeriod,
  ExpenseImport,
  ExpenseTemplate,
  ExpenseReview,
} from '../../shared/expense-import'
import { todayDate } from './billing'
import { normalizeSocietySettings } from './master-data'
import { AppError } from './errors'
import {
  financePaymentModes,
  maskAccountNumber,
  transactionSchema,
} from './finance'
import { postExpenseBatch, type ExpensePosting } from './expense-posting'

type Actor = { societyId: string; userId: string; secret: string }
const conflict = (message: string) =>
  new AppError({ code: 'CONFLICT', statusCode: 409, message })
const sign = (actor: Actor, purpose: string, data: unknown) =>
  createHmac('sha256', actor.secret)
    .update(
      JSON.stringify(['expense-import-v1', purpose, actor.societyId, data]),
    )
    .digest('hex')
const matches = (value: string, expected: string) =>
  /^[a-f0-9]{64}$/.test(value) &&
  timingSafeEqual(Buffer.from(value), Buffer.from(expected))

async function loadCatalog(
  client: PoolClient,
  actor: Actor,
  period: ExpensePeriod,
  lock = false,
) {
  const lockClause = lock ? ' for share' : ''
  const {
    rows: [society],
  } = await client.query<{
    settings: unknown
    timezone: string
    closed: boolean
  }>(
    `
    select settings,timezone,exists(select 1 from financial_period_close
      where society_id=$1 and not is_reopened and start_date <= $3::date and end_date >= $2::date) as closed
    from society_profile where id=$1 ${lockClause}`,
    [actor.societyId, period.start, period.end],
  )
  if (!society || society.closed)
    throw conflict(
      'These dates overlap a closed financial period. Choose an open range.',
    )
  const { attachmentsRequired, highValueThreshold } = normalizeSocietySettings(
    society.settings,
  )
  const { rows: categories } = await client.query<{
    id: string
    head: string
    label: string
    required: boolean
  }>(
    `
    select c.id,h.id as head, c.code || ' · ' || c.name as label, (c.requires_attachment or $2::boolean) as required
    from transaction_categories c join account_heads h on h.id=c.account_head_id
    where (c.society_id=$1 or c.society_id is null) and c.is_active and c.transaction_type='EXPENSE'
    and (h.society_id=$1 or h.society_id is null) and h.is_active and h.head_type='EXPENSE' and h.allows_manual_entries
    order by c.code ${lockClause}`,
    [actor.societyId, attachmentsRequired],
  )
  const banks = await client.query<{
    id: string
    head: string
    account_name: string
    bank_name: string
    account_number: string
    version: string
  }>(
    `
    select b.id,h.id as head,b.account_name,b.bank_name,b.account_number,b.updated_at::text as version
    from society_bank_accounts b join account_heads h on h.id=b.account_head_id
    where b.society_id=$1 and b.is_active and (h.society_id=$1 or h.society_id is null)
    and h.is_active and h.head_type='ASSET' order by b.id ${lockClause}`,
    [actor.societyId],
  )
  const accounts = banks.rows.map((b) => ({
    id: b.id,
    head: b.head,
    version: b.version,
    label: `${b.account_name} · ${b.bank_name} · ${maskAccountNumber(b.account_number)}`,
  }))
  if (!accounts.length || !categories.length)
    throw conflict(
      'Set up an active expense category and paid-from account with valid ledger mappings first.',
    )
  if (new Set(accounts.map((a) => a.label)).size !== accounts.length)
    throw conflict(
      'Two paid-from accounts have the same masked label. Give them distinct account names before importing.',
    )
  const signature = sign(actor, 'template', [
    period.start,
    period.end,
    categories,
    accounts,
    highValueThreshold,
    financePaymentModes,
  ])
  return {
    categories,
    accounts,
    highValueThreshold,
    signature,
    today: todayDate(society.timezone),
  }
}

export async function getExpenseTemplate(
  client: PoolClient,
  actor: Actor,
  period: ExpensePeriod,
): Promise<ExpenseTemplate> {
  const { categories, accounts, signature } = await loadCatalog(
    client,
    actor,
    period,
  )
  return {
    period,
    signature,
    categories: categories.map(({ label, required }) => ({ label, required })),
    accounts: accounts.map((a) => a.label),
    modes: financePaymentModes,
  }
}

// Normalize only comparison keys. Preserve the original values in the ledger.
const numberKey = (value: string) => value.replace(/\s+/g, '')
const nameKey = (value: string) => value.trim().replace(/\s+/g, ' ')

// Compare with manual entries and older imports across all dates, including unposted drafts.
async function existingExpenses(
  client: PoolClient,
  societyId: string,
  postings: ExpensePosting[],
) {
  const { rows } = await client.query<{ num: number; summary: boolean }>(
    `
    with incoming as (select * from jsonb_to_recordset($2::jsonb) as x(
      num int, vendor text, invoice text, reference text, bank uuid, day date, amount numeric, title text, checksum text, category uuid, mode text)),
    existing as (
      select t.id,t.transaction_date,t.amount,t.bank_account_id,p.mode,
        lower(btrim(regexp_replace(t.counterparty_name,'[[:space:]\u00a0]+',' ','g'))) as vendor,
        lower(btrim(regexp_replace(t.title,'[[:space:]\u00a0]+',' ','g'))) as title,
        lower(regexp_replace(t.voucher_number,'[[:space:]\u00a0]+','','g')) as invoice,
        lower(regexp_replace(p.reference_number,'[[:space:]\u00a0]+','','g')) as reference
      from transactions t left join expense_payments p on p.transaction_id=t.id and p.society_id=t.society_id
      where t.society_id=$1 and t.transaction_type='EXPENSE'
    )
    select x.num,false as summary from incoming x join existing e on e.vendor=lower(x.vendor) and e.invoice=lower(x.invoice)
    union select x.num,false from incoming x join existing e on e.bank_account_id=x.bank and e.reference=lower(x.reference)
      where (x.mode='CASH' and e.mode='CASH' and x.reference=x.invoice and e.reference=e.invoice
             and e.vendor<>lower(x.vendor)) is not true
    union select x.num,false from incoming x join existing e on e.transaction_date=x.day and e.vendor=lower(x.vendor)
      and e.amount=x.amount and e.title=lower(x.title)
    union select x.num,false from incoming x join transaction_attachments a on a.checksum=x.checksum join existing e on e.id=a.transaction_id
    -- The historical finance import combined April and May 2025 in the May voucher.
    union select x.num,true from incoming x join transactions t on t.category_id=x.category
      where t.society_id=$1 and t.transaction_type='EXPENSE' and t.status='POSTED' and t.amount>0
        and t.voucher_number like 'AJOWA-SUM-EXP-%'
        and x.day between case when t.voucher_number like 'AJOWA-SUM-EXP-202505-%' then date '2025-04-01'
          else date_trunc('month',t.transaction_date)::date end and t.transaction_date
  `,
    [
      societyId,
      JSON.stringify(
        postings.map((p) => ({
          ...p,
          vendor: nameKey(p.vendor),
          title: nameKey(p.title),
          invoice: p.invoice && numberKey(p.invoice),
          reference: numberKey(p.reference),
        })),
      ),
    ],
  )
  return {
    duplicates: new Set(rows.filter((x) => !x.summary).map((x) => x.num)),
    summaries: new Set(rows.filter((x) => x.summary).map((x) => x.num)),
  }
}

async function reviewExpenses(
  client: PoolClient,
  actor: Actor,
  input: ExpenseImport,
): Promise<ExpenseReview> {
  const { period, signature, confirmation } = input
  const catalog = await loadCatalog(client, actor, period, !!confirmation)
  if (!matches(signature, catalog.signature))
    throw conflict(
      'The selected dates, society or finance settings differ from the template. Download a fresh template.',
    )
  const rows: ExpenseReview['rows'] = input.rows.map((r) => ({
    ...r,
    errors: [],
    highValue: false,
    invoiceRequired: false,
  }))
  const seen = new Map<string, string[]>()
  // Different vendors can issue the same invoice number for cash purchases.
  // Only scope the fallback by vendor when no other payment uses that reference.
  const refKey = (account: string, reference: string) =>
    JSON.stringify([account, numberKey(reference)]).toLowerCase()
  const paymentRefs = new Set(
    rows
      .filter((r) => r.mode !== 'CASH' || r.reference)
      .map((r) => refKey(r.account, r.reference || r.invoice)),
  )
  const postings: ExpensePosting[] = []
  let paise = 0
  for (const r of rows) {
    const { errors } = r
    function unique(message: string, ...parts: (string | number)[]) {
      const key = JSON.stringify([message, ...parts]).toLowerCase()
      const prior = seen.get(key)
      if (prior) {
        if (!prior.includes(message)) prior.push(message)
        errors.push(message)
      } else seen.set(key, errors)
    }
    unique('Repeated worksheet row.', r.row)
    if (
      !z.string().date().safeParse(r.date).success ||
      r.date < period.start ||
      r.date > period.end ||
      r.date > catalog.today
    )
      errors.push('Use a date in the selected period, up to today.')
    const category = catalog.categories.find((c) => c.label === r.category)
    r.invoiceRequired = category?.required ?? false
    const account = catalog.accounts.find((a) => a.label === r.account)
    if (!category) errors.push('Select an expense category from the list.')
    if (!account) errors.push('Select a paid-from account from the list.')
    if (!r.vendor) errors.push('Enter the vendor.')
    if (!r.invoice && !r.reference)
      errors.push('Enter an invoice number or payment reference.')
    if (r.mode === 'CHEQUE' && !r.reference)
      errors.push('Enter the cheque number as the payment reference.')
    if (!financePaymentModes.some((m) => m === r.mode))
      errors.push('Choose a payment mode from the list.')
    // Missing documents are flagged for follow-up. If a file was supplied,
    // the batch still requires a matching staged document before commit.
    if (r.checksum && !r.file) errors.push('Missing invoice filename.')
    if (r.checksum) unique('Repeated invoice filename.', r.file)
    if (r.checksum) unique('Repeated invoice document.', r.checksum)
    const amount = Number(r.amount)
    if (!/^\d{1,8}(\.\d{1,2})?$/.test(r.amount) || amount <= 0)
      errors.push(
        'Enter a positive amount up to ₹99,999,999.99 with at most two decimal places.',
      )
    r.highValue =
      catalog.highValueThreshold > 0 && amount >= catalog.highValueThreshold
    const reference = r.reference || r.invoice
    if (r.invoice)
      unique(
        'Repeated invoice for this vendor.',
        nameKey(r.vendor),
        numberKey(r.invoice),
      )
    if (reference && paymentRefs.has(refKey(r.account, reference)))
      unique(
        'Repeated reference for this account.',
        r.account,
        numberKey(reference),
      )
    unique(
      'Same vendor, title, date and amount.',
      nameKey(r.vendor),
      nameKey(r.title),
      r.date,
      amount,
    )
    if (!category || !account || errors.length) continue
    const parsed = transactionSchema.safeParse({
      transactionType: 'EXPENSE',
      categoryId: category.id,
      bankAccountId: account.id,
      transactionDate: r.date,
      title: r.title,
      counterpartyName: r.vendor,
      voucherNumber: r.invoice || null,
      amount,
      description: [r.notes, `Mode: ${r.mode}`].filter(Boolean).join('\n'),
      payment: {
        bankAccountId: account.id,
        paymentDate: r.date,
        mode: r.mode,
        referenceNumber: reference,
      },
    })
    if (!parsed.success) {
      errors.push(
        ...parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      )
      continue
    }
    paise += Math.round(amount * 100)
    postings.push({
      num: r.row,
      day: r.date,
      title: r.title,
      vendor: r.vendor,
      invoice: r.invoice || null,
      reference,
      amount,
      mode: r.mode,
      description: parsed.data.description!,
      category: category.id,
      bank: account.id,
      debit: category.head,
      credit: account.head,
      filename: r.checksum ? r.file : null,
      checksum: r.checksum ?? null,
    })
  }
  const { duplicates, summaries } = await existingExpenses(
    client,
    actor.societyId,
    postings,
  )
  for (const row of rows) {
    if (summaries.has(row.row))
      row.errors.push(
        'A posted historical summary already covers this category and date. Reconcile the summary before adding expenses.',
      )
    if (duplicates.has(row.row))
      row.errors.push(
        'Possible existing expense. Check the invoice, reference, document and transaction history.',
      )
  }
  const valid = rows.every((r) => !r.errors.length)
  const token = valid
    ? sign(actor, 'review', [actor.userId, signature, rows, postings])
    : null
  const total = valid ? paise / 100 : 0
  if (!confirmation) return { rows, total, token, batchId: null }
  if (!token || !matches(confirmation, token))
    throw conflict(
      'Expenses or supporting data changed. Review again before posting.',
    )
  const batchId = randomUUID()
  const ids = await postExpenseBatch(
    client,
    actor,
    period,
    postings,
    input.files ?? [],
    batchId,
    total,
  )
  return {
    rows: rows.map((r) => ({ ...r, transactionId: ids.get(r.row)! })),
    total,
    token: null,
    batchId,
  }
}

export async function runExpenseImport(
  client: PoolClient,
  actor: Actor,
  input: ExpenseImport,
) {
  await client.query(
    input.confirmation
      ? 'begin isolation level serializable'
      : 'begin isolation level repeatable read read only',
  )
  try {
    const review = await reviewExpenses(client, actor, input)
    await client.query('commit')
    return review
  } catch (error) {
    await client.query('rollback')
    if (['40001', '40P01', '23505'].includes((error as { code: string }).code))
      throw conflict(
        'Another change conflicts with this import. Review the transaction history before retrying.',
      )
    throw error
  }
}
