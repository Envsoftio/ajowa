import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile, readdir } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { citext } from '@electric-sql/pglite/contrib/citext'
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'
import ExcelJS from 'exceljs'
import {
  getExpenseTemplate,
  runExpenseImport,
} from '../server/utils/expense-import.ts'
import {
  createFinanceTransaction,
  computePeriodCloseSummary,
} from '../server/utils/finance.ts'
import {
  buildFinanceTransactionFilterSql,
  getFinanceTransactionSummary,
  getFinanceTransactionRows,
  getFinanceTransactionSort,
  financeTransactionFromRow,
} from '../server/utils/finance-transactions.ts'
import {
  buildExpenseWorkbook,
  readExpenseWorkbook,
} from '../shared/expense-workbook.ts'
import { expenseImportSchema } from '../shared/expense-import.ts'
import { canUserAccessRoute } from '../shared/auth.ts'

const period = { start: '2024-04-01', end: '2024-06-30' }
const checksum = 'a'.repeat(64)
async function fixture(t) {
  const db = new PGlite({ extensions: { pgcrypto, citext, pg_trgm } })
  t.after(() => db.close())
  await db.exec(
    'create role anon;create role authenticated;create role service_role;',
  )
  const dir = new URL('../supabase/migrations/', import.meta.url)
  for (const name of (await readdir(dir)).sort()) {
    if (
      !/phase_3_schema|phase2_storage|phase9_finance|fix_excel_finance|expense_payments/.test(
        name,
      )
    )
      continue
    let sql = await readFile(new URL(name, dir), 'utf8')
    if (name.includes('fix_excel_finance'))
      sql = sql.split('alter table transactions')[0]
    if (name.includes('phase2_storage'))
      sql = sql.slice(
        sql.indexOf('create table if not exists public.file_objects'),
      )
    await db.exec(sql)
  }
  await db.exec(`
    insert into society_profile(code,name,settings) values('TEST','Test','{"attachmentsRequired":false}');
    insert into auth_users(name,email) values('Staff','staff@example.org');
    insert into users(society_id,auth_user_id,role,full_name,email,mobile_number)
      select s.id,u.id,'ADMIN',u.name,u.email,'9000000123' from society_profile s cross join auth_users u;
    insert into account_heads(code,name,head_type) values('EXP','Expense','EXPENSE'),('BANK','Bank','ASSET'),('INC','Other','INCOME');
    insert into transaction_categories(code,name,transaction_type,category_group,account_head_id,requires_attachment)
      select v.c,v.title,h.head_type::text::transaction_type,'Test',h.id,v.req from account_heads h
      join (values ('EXP','A','Electricity',false),('EXP','B','Maintenance',true),('INC','C','Income',false)) v(head,c,title,req) on h.code=v.head;
    insert into society_bank_accounts(society_id,account_head_id,bank_name,account_name,account_number,ifsc_code)
      select s.id,h.id,'Test Bank','Operations','0123456789','TEST' from society_profile s join account_heads h on h.code='BANK';
    insert into file_objects(id,storage_target_key,storage_object_key,original_file_name,mime_type,size_bytes,checksum,uploaded_by,related_record_type,related_record_id,upload_status)
      select gen_random_uuid(),'finance_attachments','test/invoice.pdf','invoice.pdf','application/pdf',120,'${checksum}',id,'expense_import',society_id,'READY' from users;
  `)
  const client = {
    query: async (sql, args) => {
      const result = await db.query(sql, args)
      return { ...result, rowCount: result.affectedRows }
    },
  }
  const query = async (sql) => (await db.query(sql)).rows
  const [actor] = await query(
    `select society_id as "societyId", id as "userId",'test' as secret from users`,
  )
  return { db, query, client, actor }
}

test('only staff with finance management access can open the expense import page', () => {
  const path = '/admin/finance/transactions/expense-import'
  for (const role of ['ADMIN', 'MANAGER']) {
    assert.equal(
      canUserAccessRoute(path, { role, permissions: ['finance.manage'] }),
      true,
    )
    assert.equal(
      canUserAccessRoute(path, { role, permissions: ['finance.view'] }),
      false,
    )
  }
  assert.equal(
    canUserAccessRoute(path, {
      role: 'RESIDENT',
      permissions: ['finance.manage'],
    }),
    false,
  )
})

test('copied cells cannot silently change the vendor, amount or payment defaults', async () => {
  const template = {
    period,
    categories: [{ label: 'Electricity', required: true }],
    accounts: ['Office'],
    modes: ['CASH'],
    signature: 'f'.repeat(64),
  }
  const book = new ExcelJS.Workbook()
  await book.xlsx.load(await buildExpenseWorkbook(template))
  const sheet = book.getWorksheet('Expenses')
  sheet.getCell('I1').value = 'Office'
  sheet.getCell('I2').value = 'CASH'
  sheet.getRow(5).values = [
    period.start,
    'Power',
    'Supplier',
    '00012',
    'Electricity',
    null,
    0.75,
  ]
  const read = async () =>
    readExpenseWorkbook(
      new Uint8Array(await book.xlsx.writeBuffer()).buffer,
      period,
    )
  sheet.mergeCells('B5:C5')
  await assert.rejects(read(), /merged/i)
  sheet.unMergeCells('B5:C5')
  sheet.getCell('C5').value = 'Supplier'
  sheet.getRow(5).hidden = true
  await assert.rejects(read(), /Unhide/)
  sheet.getRow(5).hidden = false
  sheet.getRow(2).hidden = true
  await assert.rejects(read(), /hidden|modified/i)
  sheet.getRow(2).hidden = false
  sheet.getCell('G5').numFmt = '0.00%'
  await assert.rejects(read(), /percentage/i)
  sheet.getCell('G5').numFmt = '#,##0.00'
  const { rows } = await read()
  assert.equal(rows[0].vendor, 'Supplier')
  assert.equal(rows[0].amount, '0.75')
  assert.equal(rows[0].mode, 'CASH')
})

test('expense workbook, review and atomic ledger match manual entry for the selected dates', async (t) => {
  const { db, query, client, actor } = await fixture(t)
  const template = await getExpenseTemplate(client, actor, period)
  assert.equal(template.categories.length, 2)
  assert.equal(template.accounts[0].includes('012345'), false)
  const book = new ExcelJS.Workbook()
  await book.xlsx.load(await buildExpenseWorkbook(template))
  const sheet = book.getWorksheet('Expenses')
  assert.equal(sheet.getCell('E5').dataValidation.type, 'list')
  assert.equal(sheet.getCell('D5').numFmt, '@')
  assert.equal(sheet.getCell('A5').protection.locked, false)
  const bytes = async () => new Uint8Array(await book.xlsx.writeBuffer()).buffer
  sheet.getRow(5).values = [
    new Date(period.start),
    'Power',
    'Vendor',
    '00012',
    template.categories[0].label,
    template.accounts[0],
    100.25,
    'BANK_TRANSFER',
    '00009',
  ]
  sheet.getRow(7).values = [
    period.end,
    'Service',
    'Vendor',
    '00013',
    template.categories[1].label,
    template.accounts[0],
    10000.5,
    'CASH',
    '',
    'invoice.pdf',
  ]
  const buffer = await bytes()
  await assert.rejects(
    readExpenseWorkbook(buffer, { ...period, end: '2024-07-01' }),
    /Wrong period/,
  )
  sheet.getCell('D5').value = 12
  await assert.rejects(readExpenseWorkbook(await bytes(), period), /Row 5/)
  sheet.getCell('D5').value = '00012'
  sheet.getCell('G5').value = { formula: '1+2', result: 3 }
  await assert.rejects(readExpenseWorkbook(await bytes(), period), /formulas/)
  const input = expenseImportSchema.parse(
    await readExpenseWorkbook(buffer, period),
  )
  const run = (body) =>
    runExpenseImport(client, actor, expenseImportSchema.parse(body))
  assert.equal(input.rows[0].invoice, '00012')
  const withoutFile = await run(input)
  assert.ok(withoutFile.token)
  assert.equal(withoutFile.rows[1].invoiceRequired, true)
  input.rows[1].checksum = checksum
  const review = await run(input)
  assert.ok(review.token, JSON.stringify(review))
  assert.equal(review.total, 10100.75)
  assert.equal(review.rows[1].highValue, true)
  const [file] = await query('select id from file_objects')
  const confirm = { ...input, confirmation: review.token, files: [file.id] }
  const edit = (patch) => [{ ...input.rows[0], ...patch }, input.rows[1]]
  for (const patch of [
    { date: '2024-03-31' },
    { date: '2024-07-01' },
    { date: '2024-04-31' },
    { amount: '10.005' },
    { amount: '0' },
    { amount: '-1' },
    { mode: 'CHEQUE', reference: '' },
    { category: 'Income' },
    { account: 'Other' },
    { reference: '00013' },
    { reference: '00 013' },
    { invoice: '00013' },
  ]) {
    const failed = await run({ ...input, rows: edit(patch) })
    assert.equal(failed.token, null, JSON.stringify(patch))
    assert.ok(failed.rows[0].errors.length)
  }
  await assert.rejects(
    run({ ...input, period: { ...period, end: '2024-07-01' } }),
    /template/,
  )
  await assert.rejects(
    run({ ...confirm, rows: edit({ amount: '30' }) }),
    /changed/,
  )
  await assert.rejects(run({ ...confirm, files: [] }), /Invoice files/)
  await db.exec(
    `update transaction_categories set requires_attachment=true where code='A'`,
  )
  await assert.rejects(run(confirm), /template/)
  await db.exec(`update transaction_categories set requires_attachment=false where code='A';
    insert into financial_period_close(society_id,start_date,end_date) select id,'2024-06-30','2024-07-05' from society_profile`)
  await assert.rejects(run(confirm), /closed/)
  await db.exec(`update financial_period_close set is_reopened=true`)
  assert.deepEqual(await query('select * from transactions'), [])
  const [{ bank }] = await query('select id as bank from society_bank_accounts')
  const cats = await query(
    'select id from transaction_categories order by code',
  )
  const manual = (r, index) =>
    createFinanceTransaction(client, {
      societyId: actor.societyId,
      actorUserId: actor.userId,
      actorRole: 'ADMIN',
      transactionType: 'EXPENSE',
      title: r.title,
      categoryId: cats[index].id,
      bankAccountId: bank,
      counterpartyName: r.vendor,
      voucherNumber: r.invoice,
      transactionDate: r.date,
      amount: Number(r.amount),
      description: 'Mode: ' + r.mode,
      payment: { mode: r.mode, referenceNumber: r.reference || r.invoice },
    })
  const report = async () => {
    const { validationSnapshot, ...summary } = await computePeriodCloseSummary(
      client,
      {
        societyId: actor.societyId,
        startDate: period.start,
        endDate: period.end,
      },
    )
    assert.equal(validationSnapshot.unpostedTransactions, 0)
    const ledger =
      await query(`select t.title,t.description,t.transaction_date,t.transaction_type,t.category_id,t.bank_account_id,t.voucher_number,t.amount,t.status,t.billing_period_id,
      p.payment_date,p.amount as paid,p.mode,p.reference_number,p.bank_account_id as paid_from,
      j.entry_date,j.description as journal,j.status as journal_status,l.line_no,l.account_head_id,l.line_type,l.amount as posted
      from transactions t join expense_payments p on t.id=p.transaction_id
      join journal_entries j on j.transaction_id=t.id and j.expense_payment_id=p.id join journal_lines l on j.id=l.journal_entry_id
      order by t.transaction_date,l.line_no`)
    return { summary, ledger }
  }
  for (const date of ['2024-03-31', '2024-07-01']) {
    await db.exec('begin')
    await manual({ ...input.rows[0], date, invoice: date, reference: date }, 0)
    await db.exec('commit')
  }
  const neighbors = () =>
    query(
      `select t.*,to_jsonb(p) as p,to_jsonb(j) as j,to_jsonb(l) as l from transactions t join expense_payments p on t.id=p.transaction_id join journal_entries j on j.transaction_id=t.id join journal_lines l on j.id=l.journal_entry_id where t.transaction_date not between '2024-04-01' and '2024-06-30' order by l.id`,
    )
  const untouched = await neighbors()
  await db.exec('begin')
  await manual(input.rows[0], 0)
  await manual(input.rows[1], 1)
  const expected = await report()
  assert.equal(expected.summary.expenseTotal, 10100.75)
  await db.exec('rollback')
  await db.exec(
    `alter table audit_events add constraint fail_test check(event_key <> 'finance.expenses.imported')`,
  )
  await assert.rejects(run(confirm), /fail_test/)
  assert.equal((await report()).summary.expenseTotal, 0)
  assert.deepEqual(await query('select * from transaction_attachments'), [])
  assert.equal(
    (await query('select related_record_type from file_objects'))[0]
      .related_record_type,
    'expense_import',
  )
  await db.exec('alter table audit_events drop constraint fail_test')
  const posted = await run(confirm)
  assert.ok(posted.batchId)
  const filters = {
    transactionType: 'EXPENSE',
    dateFrom: period.start,
    dateTo: period.end,
  }
  const filterSql = buildFinanceTransactionFilterSql(actor.societyId, filters)
  assert.deepEqual(
    await getFinanceTransactionSummary(client, filterSql, filters),
    {
      total: 2,
      income: 0,
      expense: review.total,
      missingAttachments: 1,
    },
  )
  const listing = await getFinanceTransactionRows(client, filterSql, {
    ...getFinanceTransactionSort(filters),
    limit: 20,
  })
  const items = listing.rows.map(financeTransactionFromRow)
  assert.equal(items.length, 2)
  for (const item of items) {
    assert.equal(item.expensePaymentCount, 1)
    assert.equal(item.expensePaymentTotal, item.amount)
    assert.equal(item.latestExpensePaymentDate, item.transactionDate)
    assert.equal(item.hasAttachments, item.title === 'Service')
  }
  assert.deepEqual(await report(), expected)
  assert.deepEqual(await neighbors(), untouched)
  assert.equal((await query('select * from audit_event_entities')).length, 2)
  assert.equal(
    (await query('select * from transaction_attachments'))[0].transaction_id,
    posted.rows[1].transactionId,
  )
  assert.equal((await run(input)).token, null)
  await assert.rejects(run(confirm), /changed/)
  assert.deepEqual(await report(), expected)
})

test('historical summary overlap, period boundaries, stale previews and full-size cross-year imports', async (t) => {
  const { db, client, actor, query } = await fixture(t)
  await db.exec(`
    insert into transactions(society_id,transaction_type,category_id,title,voucher_number,transaction_date,amount,status)
    select s.id,'EXPENSE',c.id,'April and May 2025','AJOWA-SUM-EXP-202505-A','2025-05-31',3000,'POSTED'
    from society_profile s cross join transaction_categories c where c.code='A';
    insert into society_profile(code,name) values('OTHER','Other society');
    insert into transaction_categories(code,name,transaction_type,category_group,account_head_id,society_id)
    select 'D','Other society','EXPENSE','Other',h.id,s.id from society_profile s join account_heads h on h.code='EXP' where s.code='OTHER'
  `)
  const dates = { start: '2024-12-31', end: '2025-06-01' }
  const template = await getExpenseTemplate(client, actor, dates)
  assert.equal(template.categories.length, 2)
  const entry = {
    date: '2025-04-01',
    title: 'Electricity',
    vendor: 'Test vendor',
    invoice: '0001',
    category: template.categories[0].label,
    account: template.accounts[0],
    amount: '0.01',
    mode: 'UPI',
    reference: 'REF1',
    file: '',
    notes: '',
    row: 5,
  }
  const input = { period: dates, signature: template.signature, rows: [entry] }
  const run = (body) =>
    runExpenseImport(client, actor, expenseImportSchema.parse(body))
  for (const date of ['2025-04-01', '2025-05-31']) {
    const result = await run({ ...input, rows: [{ ...entry, date }] })
    assert.equal(result.token, null)
    assert.match(result.rows[0].errors.join(), /historical summary/)
  }
  assert.ok(
    (await run({ ...input, rows: [{ ...entry, date: '2025-06-01' }] })).token,
  )
  const rows = Array.from({ length: 500 }, (_, i) => ({
    ...entry,
    row: i + 5,
    date: i % 2 ? '2025-01-01' : '2024-12-31',
    title: 'Power ' + i,
    invoice: 'INV-' + i,
    reference: 'PAY-' + i,
  }))
  const body = { ...input, rows }
  const review = await run(body)
  assert.ok(review.token)
  assert.equal(review.total, 5)
  const confirm = { ...body, confirmation: review.token }
  await assert.rejects(
    runExpenseImport(
      client,
      { ...actor, userId: crypto.randomUUID() },
      confirm,
    ),
    /changed/,
  )
  await db.exec(
    `update society_profile set settings='{"attachmentsRequired":true}' where code='TEST'`,
  )
  await assert.rejects(run(confirm), /template/)
  await db.exec(
    `update society_profile set settings='{"attachmentsRequired":false}' where code='TEST'`,
  )
  const posted = await run(confirm)
  assert.equal(posted.rows.length, 500)
  assert.deepEqual(
    await query(`select left(voucher_number,7) as prefix,count(*)::int as n,sum(p.amount)::text as total
    from journal_entries j join expense_payments p on j.expense_payment_id=p.id group by 1 order by 1`),
    [
      { prefix: 'JV-2024', n: 250, total: '2.50' },
      { prefix: 'JV-2025', n: 250, total: '2.50' },
    ],
  )
  assert.equal(
    (
      await query(
        "select amount from transactions where voucher_number='AJOWA-SUM-EXP-202505-A'",
      )
    )[0].amount,
    '3000.00',
  )
})

test('Excel alone posts entries with required invoices, then manual uploads leave ledger and totals unchanged', async (t) => {
  const { client, actor, query, db } = await fixture(t)
  await db.exec(
    `update society_profile set settings='{"attachmentsRequired":true}'`,
  )
  const template = await getExpenseTemplate(client, actor, period)
  const book = new ExcelJS.Workbook()
  await book.xlsx.load(await buildExpenseWorkbook(template))
  const sheet = book.getWorksheet('Expenses')
  assert.equal(sheet.getCell('I1').protection.locked, false)
  assert.equal(sheet.getCell('I2').dataValidation.type, 'list')
  sheet.getCell('I1').value = template.accounts[0]
  sheet.getCell('I2').value = 'UPI'
  sheet.getRow(5).values = [
    period.start,
    'Power',
    'City',
    '00012',
    template.categories[0].label,
    null,
    124.37,
    null,
    'UPI-11',
    null,
    'Monthly bill',
  ]
  sheet.getRow(8).values = [
    period.end,
    'Service',
    'Provider',
    '00013',
    template.categories[1].label,
    null,
    200.08,
    'bank transfer',
    'UTR-034',
  ]
  const input = expenseImportSchema.parse(
    await readExpenseWorkbook(
      new Uint8Array(await book.xlsx.writeBuffer()).buffer,
      period,
    ),
  )
  assert.equal(input.rows.length, 2)
  const cashRows = input.rows.map((row) => ({
    ...row,
    mode: 'CASH',
    reference: '',
    invoice: '101',
  }))
  assert.ok(
    (await runExpenseImport(client, actor, { ...input, rows: cashRows })).token,
  )
  cashRows[1].vendor = cashRows[0].vendor
  assert.equal(
    (await runExpenseImport(client, actor, { ...input, rows: cashRows })).token,
    null,
  )
  const preview = await runExpenseImport(client, actor, input)
  assert.ok(preview.token)
  assert.equal(preview.total, 324.45)
  assert.ok(preview.rows.every((r) => r.invoiceRequired && !r.checksum))
  const posted = await runExpenseImport(client, actor, {
    ...input,
    confirmation: preview.token,
  })
  const id = posted.rows[0].transactionId
  const duplicate = await runExpenseImport(client, actor, {
    ...input,
    rows: [
      {
        ...input.rows[0],
        invoice: 'DIFFERENT',
        reference: 'upi- 11',
        title: 'Edited title',
      },
    ],
  })
  assert.equal(duplicate.token, null)
  assert.match(duplicate.rows[0].errors.join(), /existing expense/)
  const financial = () =>
    query(`select to_jsonb(t) as t,to_jsonb(p) as p,to_jsonb(j) as journal,to_jsonb(l) as line
    from transactions t join expense_payments p on t.id=p.transaction_id
    join journal_entries j on j.expense_payment_id=p.id join journal_lines l on j.id=l.journal_entry_id order by t.transaction_date,l.line_no`)
  const before = await financial()
  assert.equal(before.length, 4)
  assert.equal(before[0].t.status, 'POSTED')
  assert.equal(before[0].p.mode, 'UPI')
  assert.equal(before[0].p.reference_number, 'UPI-11')
  assert.equal(before[0].t.description, 'Monthly bill\nMode: UPI')
  assert.equal(before[2].p.mode, 'BANK_TRANSFER')
  const summary = async (attachment = '') => {
    const filters = {
      transactionType: 'EXPENSE',
      dateFrom: period.start,
      dateTo: period.end,
      attachment,
      status: 'POSTED',
    }
    return getFinanceTransactionSummary(
      client,
      buildFinanceTransactionFilterSql(actor.societyId, filters),
      filters,
    )
  }
  assert.equal((await summary('missing')).total, 2)
  const { linkExpenseInvoice } =
    await import('../server/utils/expense-invoices.ts')
  const [file] = await query('select id from file_objects')
  const doc = {
    filename: 'invoice.pdf',
    checksum,
    fileId: file.id,
    date: period.start,
    amount: 124.37,
  }
  await assert.rejects(
    linkExpenseInvoice(client, actor, id, { ...doc, date: '2024-03-31' }),
    /changed/,
  )
  await assert.rejects(
    linkExpenseInvoice(
      client,
      { ...actor, userId: crypto.randomUUID() },
      id,
      doc,
    ),
    /Invoice files/,
  )
  await assert.rejects(
    linkExpenseInvoice(client, actor, id, { ...doc, checksum: 'd'.repeat(64) }),
    /Invoice files/,
  )
  await linkExpenseInvoice(client, actor, id, doc)
  await assert.rejects(linkExpenseInvoice(client, actor, id, doc), /already/)
  assert.equal((await summary('missing')).total, 1)
  assert.equal((await summary()).expense, 324.45)
  assert.deepEqual(await financial(), before)
  assert.equal((await runExpenseImport(client, actor, input)).token, null)
})

test('private multipart invoice upload reassembles 10 MB, verifies content, rejects ambiguous matches and removes parts', async (t) => {
  const { client, actor, query } = await fixture(t)
  const { uploadExpenseInvoice, matchExpenseInvoices, invoiceMaxSize } =
    await import('../shared/expense-invoices.ts')
  const { receiveExpenseInvoice } =
    await import('../server/utils/expense-invoices.ts')
  const { readMultipartFormParts } =
    await import('../server/utils/multipart.ts')
  const { getDatabasePool } = await import('../server/utils/database.ts')
  const { getSupabaseAdminClient } = await import('../server/utils/supabase.ts')
  const env = {
    DATABASE_URL: 'postgres://local:demo@127.0.0.1:59199/demo',
    NUXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:59199',
    NUXT_PUBLIC_SUPABASE_ANON_KEY: 'demo',
    SUPABASE_SERVICE_ROLE_KEY: 'demo',
    BETTER_AUTH_SECRET: 'demo',
    QR_SECRET: 'demo',
  }
  for (const [k, v] of Object.entries(env)) {
    const original = process.env[k]
    process.env[k] = v
    t.after(() => {
      if (original === undefined) delete process.env[k]
      else process.env[k] = original
    })
  }
  t.mock.method(getDatabasePool(), 'query', client.query)
  const objects = new Map()
  t.mock.method(getSupabaseAdminClient().storage, 'from', (name) => {
    assert.equal(name, 'finance-attachments')
    return {
      upload: async (key, bytes) => {
        objects.set(key, Buffer.from(bytes))
        return { error: null }
      },
      download: async (key) => ({
        data: new Blob([objects.get(key)]),
        error: null,
      }),
      remove: async (keys) => {
        keys.forEach((k) => objects.delete(k))
        return { error: null }
      },
    }
  })
  const contents = Buffer.alloc(invoiceMaxSize, 32)
  contents.write('%PDF-1.7')
  const file = new File([contents], 'INV-01.pdf', { type: 'application/pdf' })
  const row = { invoice: 'INV-01', file: '' }
  await assert.rejects(
    matchExpenseInvoices([row, { ...row }], [file]),
    /exactly one/,
  )
  await assert.rejects(
    matchExpenseInvoices(
      [{ invoice: 'INV-02', file: 'INV-01.pdf' }, row],
      [file],
    ),
    /exactly one/,
  )
  await matchExpenseInvoices([row], [file])
  assert.equal(row.file, file.name)
  const user = { id: actor.userId, societyId: actor.societyId }
  let uploads = 0
  async function send(body) {
    const req = new Request('http://localhost', { method: 'POST', body })
    const rawBody = Buffer.from(await req.arrayBuffer())
    assert.ok(rawBody.length < 4500000)
    const parts = await readMultipartFormParts({
      method: 'POST',
      node: { req: { headers: Object.fromEntries(req.headers), rawBody } },
    })
    uploads++
    if (uploads === 3) {
      await assert.rejects(
        receiveExpenseInvoice({ ...user, id: crypto.randomUUID() }, parts),
        /expired/,
      )
      const tampered = parts.map((p) =>
        p.name === 'file' ? { ...p, data: Buffer.from('changed') } : p,
      )
      await assert.rejects(
        receiveExpenseInvoice(user, tampered),
        /does not match/,
      )
    }
    return (await receiveExpenseInvoice(user, parts)).id
  }
  const id = await uploadExpenseInvoice(file, row.checksum, send)
  assert.equal(uploads, 3)
  assert.equal(objects.size, 1)
  assert.ok([...objects.values()][0].equals(contents))
  const [saved] = await query(
    "select id,checksum from file_objects where original_file_name='INV-01.pdf'",
  )
  assert.deepEqual(saved, { id, checksum: row.checksum })
  assert.deepEqual(
    await query(
      "select * from file_objects where related_record_type='expense_import_part'",
    ),
    [],
  )
  // Exercise the manual multipart branch with the same browser form fields.
  const { invoiceChecksum } = await import('../shared/expense-invoices.ts')
  const { createContentDisposition } =
    await import('../server/utils/file-response.ts')
  const { validateHeaderValue } = await import('node:http')
  t.mock.method(getDatabasePool(), 'connect', async () => ({
    ...client,
    release() {},
  }))
  const template = await getExpenseTemplate(client, actor, period)
  const input = expenseImportSchema.parse({
    period,
    signature: template.signature,
    rows: [
      {
        row: 5,
        date: period.start,
        title: 'Power',
        vendor: 'Power supplier',
        amount: '12.50',
        category: template.categories[1].label,
        account: template.accounts[0],
        mode: 'CASH',
        invoice: 'INV-45',
        reference: '',
        file: '',
        notes: '',
      },
    ],
  })
  const review = await runExpenseImport(client, actor, input)
  const posted = await runExpenseImport(client, actor, {
    ...input,
    confirmation: review.token,
  })
  const document = new File(['%PDF-1.7 sample'], 'बिल; April – INV-45.pdf', {
    type: 'application/pdf',
  })
  await uploadExpenseInvoice(
    document,
    await invoiceChecksum(document),
    async (form) => {
      form.append('transactionId', posted.rows[0].transactionId)
      form.append('date', period.start)
      form.append('amount', '12.50')
      return send(form)
    },
  )
  const [attachment] = await query(
    'select file_name,transaction_id from transaction_attachments',
  )
  assert.equal(attachment.transaction_id, posted.rows[0].transactionId)
  assert.equal(attachment.file_name, document.name)
  const header = createContentDisposition('inline', attachment.file_name)
  validateHeaderValue('content-disposition', header)
  assert.ok(header.includes(encodeURIComponent(document.name)))
})
