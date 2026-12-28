import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { citext } from '@electric-sql/pglite/contrib/citext'
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'
import ExcelJS from 'exceljs'
import {
  getCamTemplate,
  runCamImport,
  listCamPeriods,
} from '../server/utils/cam-payment-import.ts'
import {
  buildCamWorkbook,
  readCamWorkbook,
} from '../shared/cam-payment-workbook.ts'
import { camImportSchema } from '../shared/cam-payment-import.ts'

async function fixture(db) {
  await db.exec(
    'create role anon;create role authenticated;create role service_role;',
  )
  const dir = new URL('../supabase/migrations/', import.meta.url)
  for (const name of (await readdir(dir)).sort()) {
    if (
      !/phase_3_schema|phase7_payments|phase8_qr|phase9_finance_accounts|removed_users|billing_period_charge_type|fix_excel_finance|cam_advance|cam_payment_arrangements|cam_installment|dg_set_advance|easebuzz_payment_gateway|cam_dg_payment_isolation|unique_invoice/.test(
        name,
      )
    )
      continue
    let sql = await readFile(new URL(name, dir), 'utf8')
    if (name.includes('fix_excel_finance'))
      sql = sql.split('alter table transactions')[0]
    await db.exec(sql)
  }
  await db.exec(`
    insert into society_profile(code,name) values('TST','Test society');
    insert into blocks(society_id,code,name) select id,'A','Tower A' from society_profile;
    insert into flats(society_id,block_id,flat_number,unit_type)
      select society_id,id,n::text,'2BHK' from blocks cross join generate_series(101,103)n;
    insert into auth_users(name,email) select flat_number,flat_number||'@example.org' from flats;
    insert into users(society_id,auth_user_id,role,full_name,email,mobile_number)
      select f.society_id,a.id,'RESIDENT','Resident '||a.name,a.email,'9000000'||a.name
      from flats f join auth_users a on a.name=f.flat_number;
    insert into flat_residents(flat_id,user_id,relationship_type,is_billing_contact)
      select f.id,u.id,'OWNER',true from flats f join users u on u.full_name='Resident '||f.flat_number;
    insert into billing_periods(society_id,label,frequency,charge_type,start_date,end_date,due_date)
      select id,v.label,'QUARTERLY',kind,d::date,d::date+interval '3 months - 1 day',d::date+10
      from society_profile cross join (values('Q1','CAM','2024-01-01'),('Q2','CAM','2024-04-01'),
        ('Q3','CAM','2024-07-01'),('DG','DG_SET','2024-04-01')) v(label,kind,d);
    insert into maintenance_dues(society_id,billing_period_id,flat_id,due_date,base_amount,total_amount,balance_amount)
      select f.society_id,b.id,f.id,b.due_date,300,300,300 from flats f cross join billing_periods b;
    insert into account_heads(code,name,head_type) values ('INC-MAINT','CAM','INCOME'),('BANK','Bank','ASSET'),('INC-LATE-FEE','Fee','INCOME') on conflict do nothing;
    insert into society_bank_accounts(society_id,account_head_id,bank_name,account_name,account_number,ifsc_code)
      select s.id,h.id,'Test bank','Bank','123','TEST' from society_profile s join account_heads h on h.code='BANK';
  `)
}

test('CAM workbook and PostgreSQL batch are scoped, reviewed, atomic and replay safe', async (t) => {
  const db = new PGlite({ extensions: { pgcrypto, citext, pg_trgm } })
  t.after(() => db.close())
  await fixture(db)
  const client = {
    query: async (sql, values) => {
      const result = await db.query(sql, values)
      return { ...result, rowCount: result.affectedRows }
    },
  }
  const query = async (sql) => (await db.query(sql)).rows
  const [actor] = await query(
    `select society_id as "societyId",id as "userId",'test' as secret,'TST' as "societyCode" from users limit 1`,
  )
  const [{ id: accountId }] = await query(
    'select id from society_bank_accounts',
  )
  const periods = await listCamPeriods(client, actor.societyId)
  assert.equal(periods.length, 3)
  const period = periods.find((p) => p.label === 'Q2')
  const otherPeriods = () =>
    query(`select d.* from maintenance_dues d join billing_periods b
    on b.id=d.billing_period_id where b.label<>'Q2' order by d.id`)
  const beforeOther = await otherPeriods()
  const template = await getCamTemplate(client, actor, period.id)
  assert.equal(template.bills.length, 3)
  const book = new ExcelJS.Workbook()
  await book.xlsx.load(await buildCamWorkbook(template))
  const sheet = book.worksheets[0]
  assert.equal(sheet.getCell('E5').protection.locked, false)
  assert.equal(sheet.getColumn(12).hidden, true)
  assert.equal(sheet.getCell('G5').dataValidation.type, 'list')
  sheet.getCell('E5').value = 300
  sheet.getCell('F5').value = new Date('2024-04-05')
  sheet.getCell('G5').value = 'NEFT'
  sheet.getCell('H5').value = '00001234'
  sheet.getCell('E6').value = 100.25
  sheet.getCell('F6').value = '2024-04-05'
  sheet.getCell('G6').value = 'CASH'
  sheet.getCell('H6').value = 'CASH-21'
  const bytes = async () => new Uint8Array(await book.xlsx.writeBuffer()).buffer
  const parsed = await readCamWorkbook(await bytes(), period)
  assert.equal(parsed.rows.length, 2)
  assert.equal(parsed.rows[0].reference, '00001234')
  await assert.rejects(
    readCamWorkbook(await bytes(), periods[0]),
    /Wrong period/,
  )
  sheet.getCell('E6').value = { formula: '50+50', result: 100 }
  await assert.rejects(readCamWorkbook(await bytes(), period), /Formulas/)
  const request = camImportSchema.parse({
    ...parsed,
    periodId: period.id,
    accountId,
  })
  const run = (body) => runCamImport(client, actor, body)
  const change = (fields) => ({
    ...request,
    rows: [request.rows[0], { ...request.rows[1], ...fields }],
  })
  for (const fields of [
    { amount: '0' },
    { amount: '100.001' },
    { amount: '301' },
    { date: '2024-03-31' },
    { date: '2024-04-31' },
    { method: 'CHEQUE' },
    { reference: '00001234' },
    { flat: 'Tower A 101' },
    { dueId: request.rows[0].dueId },
    { resident: 'Someone else' },
  ]) {
    const review = await run(change(fields))
    assert.equal(review.token, null, JSON.stringify(fields))
    assert.ok(review.rows[1].errors.length)
  }
  assert.equal((await run({ ...request, periodId: periods[0].id })).token, null)
  // Keep the payment date, flat and amount identical. Even a legitimately
  // signed row from the same flat in a different quarter must fail.
  const q1 = periods.find((p) => p.label === 'Q1')
  const earlier = await getCamTemplate(client, actor, q1.id)
  const wrongBill = earlier.bills.find((b) => b.flat === request.rows[1].flat)
  const mixed = change({ ...wrongBill, balance: String(wrongBill.balance) })
  const mixedPreview = await run(mixed)
  assert.equal(mixedPreview.token, null)
  assert.deepEqual(mixedPreview.rows[0].errors, [])
  assert.match(
    mixedPreview.rows[1].errors.join(),
    /No matching open CAM invoice/,
  )
  const dg = (
    await query(`select id from billing_periods where charge_type='DG_SET'`)
  )[0]
  await assert.rejects(getCamTemplate(client, actor, dg.id), /unlocked CAM/)
  assert.equal((await run({ ...request, periodId: dg.id })).token, null)
  await db.exec(`
    insert into financial_period_close(society_id,start_date,end_date)
      select id,'2024-04-01','2024-04-30' from society_profile
  `)
  assert.match((await run(request)).rows[0].errors.join(), /closed/)
  await db.exec('update financial_period_close set is_reopened=true')
  await db.exec(`
    insert into cam_advance_coverages(society_id,flat_id,covered_from,covered_until)
      select society_id,id,'2024-01-01','2024-12-31' from flats where flat_number='102'
  `)
  assert.match((await run(request)).rows[1].errors.join(), /coverage/)
  await db.exec('delete from cam_advance_coverages')
  await db.exec(`
    insert into billing_periods(society_id,label,frequency,charge_type,start_date,end_date,due_date)
      select id,'Annual','YEARLY','CAM','2024-01-01','2024-12-31','2024-01-10' from society_profile;
    insert into maintenance_dues(society_id,billing_period_id,flat_id,due_date,base_amount,total_amount,balance_amount)
      select f.society_id,b.id,f.id,b.due_date,1200,1200,1200 from flats f cross join billing_periods b
      where b.label='Annual' and f.flat_number='101'
  `)
  assert.match((await run(request)).rows[0].errors.join(), /overlap/)
  await db.exec('delete from maintenance_dues where base_amount=1200')
  const preview = await run(request)
  assert.ok(preview.token, JSON.stringify(preview.rows))
  assert.equal(preview.total, 400.25)
  assert.equal(preview.rows[1].after, 199.75)
  const confirmation = preview.token
  await assert.rejects(run({ ...mixed, confirmation }), /changed/)
  await assert.rejects(
    run({ ...request, periodId: q1.id, confirmation }),
    /changed/,
  )
  const [otherUser] = await query(
    `select id from users where id<>'${actor.userId}' limit 1`,
  )
  await assert.rejects(
    runCamImport(
      client,
      { ...actor, userId: otherUser.id },
      { ...request, confirmation },
    ),
    /changed/,
  )
  assert.equal((await query('select * from payments')).length, 0)
  await assert.rejects(
    run({ ...change({ amount: '50' }), confirmation }),
    /changed/,
  )
  const confirm = () => run({ ...request, confirmation })
  // A resident can start checkout between the staff preview and confirmation.
  await db.exec(`
    with pending as (
      insert into payments(society_id,payer_user_id,received_for_flat_id,charge_type,
        status,mode,payment_date,amount,payment_provider)
      select f.society_id,fr.user_id,f.id,'CAM','INITIATED','ONLINE_GATEWAY',
        '2024-04-05',300,'EASEBUZZ'
      from flats f join flat_residents fr on fr.flat_id=f.id where f.flat_number='101'
      returning id,society_id
    )
    insert into payment_gateway_attempts(payment_id,society_id,provider,merchant_transaction_id,
      idempotency_key,request_fingerprint,amount)
    select id,society_id,'EASEBUZZ','TESTTXN','TESTKEY',repeat('a',64),300 from pending
  `)
  await assert.rejects(confirm(), /changed/)
  const pending = await run(request)
  assert.equal(pending.token, null)
  assert.match(pending.rows[0].errors.join(), /pending online/)
  assert.equal((await query('select * from payment_allocations')).length, 0)
  await db.exec(
    "delete from payment_gateway_attempts; delete from payments where mode='ONLINE_GATEWAY'",
  )
  await db.query('update billing_periods set is_locked=true where id=$1', [
    period.id,
  ])
  await assert.rejects(confirm(), /changed/)
  await db.query('update billing_periods set is_locked=false where id=$1', [
    period.id,
  ])
  await db.exec(
    "alter table payment_effect_jobs add constraint force_rollback check(job_type<>'RECEIPT_NOTIFICATION')",
  )
  await assert.rejects(confirm(), /force_rollback/)
  assert.equal((await query('select * from payments')).length, 0)
  assert.equal((await query('select * from journal_entries')).length, 0)
  assert.equal(
    (await query("select * from maintenance_dues where status<>'OPEN'")).length,
    0,
  )
  await db.exec(
    'alter table payment_effect_jobs drop constraint force_rollback',
  )
  // Simulate a downstream write hitting another open quarter with the same
  // flat and amounts. The final reconciliation must catch it before commit.
  await db.exec(`
    create function wrong_quarter() returns trigger language plpgsql as $$
    begin
      select md.id into new.maintenance_due_id from maintenance_dues md
      join billing_periods bp on bp.id=md.billing_period_id
      where bp.label='Q1' and md.flat_id=(select flat_id from maintenance_dues where id=new.maintenance_due_id);
      return new;
    end $$;
    create trigger wrong_quarter before insert on payment_allocations
      for each row execute function wrong_quarter();
  `)
  await assert.rejects(confirm(), /entire import was rolled back/)
  assert.equal((await query('select * from payments')).length, 0)
  assert.equal((await query('select * from payment_allocations')).length, 0)
  await db.exec('drop trigger wrong_quarter on payment_allocations')
  const posted = await confirm()
  assert.equal(posted.receipts.length, 2)
  await assert.rejects(confirm(), /changed/)
  assert.equal((await query('select * from payments')).length, 2)
  assert.equal((await query('select * from payment_allocations')).length, 2)
  assert.equal(
    (await query("select * from journal_entries where status='POSTED'")).length,
    2,
  )
  assert.equal((await query('select * from payment_effect_jobs')).length, 4)
  assert.equal(
    (await query('select * from resident_advance_credits')).length,
    0,
  )
  assert.equal((await query('select * from cam_advance_coverages')).length, 1)
  assert.equal(
    (
      await query(
        "select * from audit_events where event_key='cam.payments.imported'",
      )
    ).length,
    1,
  )
  assert.deepEqual(
    await query(`select b.label,d.status,d.paid_amount::text as paid from maintenance_dues d
    join billing_periods b on b.id=d.billing_period_id where d.status<>'OPEN' order by paid`),
    [
      { label: 'Q2', status: 'PARTIALLY_PAID', paid: '100.25' },
      { label: 'Q2', status: 'PAID', paid: '300.00' },
    ],
  )

  assert.deepEqual(await otherPeriods(), beforeOther)
  assert.equal(
    (
      await query(
        `select * from journal_entries where billing_period_id is distinct from '${period.id}'`,
      )
    ).length,
    0,
  )
  assert.equal(
    (
      await query(
        `select * from user_access_status where billing_period_id <> '${period.id}'`,
      )
    ).length,
    0,
  )
  assert.equal(
    (
      await query(
        `select * from cam_advance_coverages where covered_from <> '2024-04-01' or covered_until <> '2024-06-30'`,
      )
    ).length,
    0,
  )
  const freshEntry = async () => {
    const updated = await getCamTemplate(client, actor, period.id)
    const bill = updated.bills.find((row) => row.flat === 'Tower A 102')
    return { ...request.rows[1], ...bill, balance: String(bill.balance) }
  }
  const one = (row) => ({ ...request, rows: [row] })
  const second = await freshEntry()
  assert.match(
    (
      await run(one({ ...second, amount: '10', reference: 'cash-21' }))
    ).rows[0].errors.join(),
    /already recorded/,
  )
  assert.match(
    (await run(one({ ...second, reference: 'CASH-22' }))).rows[0].errors.join(),
    /already exists/,
  )
  const changed = one({ ...second, amount: '55', reference: 'CASH-22' })
  const approved = await run(changed)
  assert.ok(approved.token)
  await db.exec(
    "update users set full_name='Different resident' where full_name='Resident 102'",
  )
  await assert.rejects(
    run({ ...changed, confirmation: approved.token }),
    /changed/,
  )
  await db.exec(`update society_profile set settings='{"lateFeePerDay":1}'`)
  const latePayment = one({
    ...(await freshEntry()),
    date: '2024-06-10',
    amount: '55',
    reference: 'CASH-23',
  })
  const latePreview = await run(latePayment)
  assert.ok(latePreview.token)
  assert.ok(latePreview.rows[0].lateFee > 0)
  await run({ ...latePayment, confirmation: latePreview.token })
  const another = one({
    ...(await freshEntry()),
    date: '2024-06-10',
    amount: '12',
    reference: 'CASH-24',
  })
  const anotherPreview = await run(another)
  assert.ok(anotherPreview.token)
  assert.equal(anotherPreview.rows[0].lateFee, 0)
  await run({ ...another, confirmation: anotherPreview.token })
  assert.deepEqual(await otherPeriods(), beforeOther)
})
