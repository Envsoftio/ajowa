import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveChargeBreakdown } from '../server/utils/billing.ts'
import {
  getDgBillCurrentChargeLabel,
  resolveBillPdfAmountAllocation,
  resolveDgBillAmountSummary,
  resolveDgBillPreviousReferenceAmount,
} from '../server/utils/dg-bill-amounts.ts'

test('new DG bills round up metered usage once even with previously saved fractional charges', () => {
  const reading = {
    label: 'Power Back Up Charges',
    source: 'MONTHLY_DG_METER_CHARGE',
    chargeType: 'DG_SET',
    calculationMethod: 'FIXED',
    consumedUnits: 10.01,
    ratePerUnit: 29,
    amount: 290.29,
    previousOutstanding: 19.75,
  }
  const [charge] = resolveChargeBreakdown(
    [], [], [{ flatId: 'flat', charges: [reading] }], 'standard', 'flat', null,
    { cycleMultiplier: 3 },
  )
  assert.deepEqual(charge, { ...reading, amount: 291 })
  assert.equal(reading.amount, 290.29)
})

test('metered DG rounds the product without rounding units, balances or unrelated charges', () => {
  const dg = { label: 'DG Set', chargeType: 'DG_SET', amount: 0 }
  const fixed = { ...dg, source: 'DG_OPENING_BALANCE', amount: 12.35 }
  const other = { label: 'Water', chargeType: 'OTHER', consumedUnits: 1.5, ratePerUnit: 5, amount: 7.5 }
  const charges = resolveChargeBreakdown([
    { ...dg, consumedUnits: 1.5, ratePerUnit: 29 },
    { ...dg, consumedUnits: 0.01, ratePerUnit: 0.01 },
    { ...dg, consumedUnits: 0, ratePerUnit: 29 },
    { ...dg, consumedUnits: 1000, ratePerUnit: 4.03 },
    fixed,
    other,
  ], [], [], 'standard', 'flat')
  assert.deepEqual(charges.map((charge) => charge.amount), [44, 1, 0, 4030, 12.35, 7.5])
})

test('DG uses all supplied decimals, including differences between two meter readings', () => {
  const dg = { label: 'DG Set', chargeType: 'DG_SET', ratePerUnit: 29, amount: 0 }
  const charges = resolveChargeBreakdown([
    { ...dg, consumedUnits: 10.001 },
    { ...dg, consumedUnits: 0.004 },
    { ...dg, consumedUnits: 1e-7 },
    { ...dg, consumedUnits: 10, ratePerUnit: 29.00001 },
    { ...dg, openingReading: 100.123, closingReading: 110.124, consumedUnits: 10 },
    { ...dg, openingReading: 0.1, closingReading: 0.4, ratePerUnit: 10 },
    { ...dg, consumedUnits: 0.03449 },
  ], [], [], 'standard', 'flat')
  assert.deepEqual(charges.map((charge) => charge.amount), [291, 1, 1, 291, 291, 3, 2])
  assert.equal(charges[4].consumedUnits, 10.001)
})

test('untyped DG readings use legacy labels or source without repricing other charges', () => {
  const reading = { label: 'DG Set', consumedUnits: 10.01, ratePerUnit: 29, amount: 290.29 }
  const charges = resolveChargeBreakdown([
    reading,
    { ...reading, label: 'Power Back Up Charges' },
    { ...reading, label: 'Meter', source: 'MONTHLY_DG_METER_CHARGE' },
    { ...reading, label: 'Water' },
    { ...reading, chargeType: 'OTHER' },
    { ...reading, source: 'DG_OPENING_BALANCE' },
    { ...reading, ratePerUnit: null },
  ], [], [], 'standard', 'flat')
  assert.deepEqual(charges.map((charge) => charge.amount), [291, 291, 291, 290.29, 290.29, 290.29, 290.29])
  assert.ok(charges.slice(0, 3).every((charge) => charge.chargeType === 'DG_SET'))
})

test('labels carried-forward DG PDFs separately from current DG bills', () => {
  assert.equal(
    getDgBillCurrentChargeLabel('DG_OPENING_BALANCE'),
    'CARRIED-FORWARD DG BALANCE',
  )
  assert.equal(
    getDgBillCurrentChargeLabel('GENERATED_BILL'),
    'CURRENT DG SET CHARGES',
  )
})

test('hides a legacy DG reference when a real prior DG balance is payable', () => {
  assert.equal(
    resolveDgBillPreviousReferenceAmount({
      previousOutstandingAmount: 406,
      legacyReferenceAmount: 406,
    }),
    0,
  )
  assert.equal(
    resolveDgBillPreviousReferenceAmount({
      previousOutstandingAmount: 0,
      legacyReferenceAmount: 406,
    }),
    406,
  )
})

test('keeps the existing pure CAM PDF total unchanged', () => {
  const allocation = resolveBillPdfAmountAllocation({
    hasDgSection: false,
    maintenanceSectionTotal: 1_275.55,
    mixedDgComponentAmount: 0,
    currentDueBalanceAmount: 1_100,
    previousOutstandingAmount: 175.55,
  })

  assert.deepEqual(allocation, {
    dgSectionBalanceAmount: null,
    totalPayable: 1_275.55,
  })
})

test('shows the previous DG amount for reference without adding it to payable', () => {
  const summary = resolveDgBillAmountSummary({
    currentChargeAmount: 1_000,
    previousOutstandingAmount: 0,
    previousReferenceAmount: 200,
    interestAmount: 30,
    lateFeeAmount: 20,
    paidAmount: 300,
    advanceAppliedAmount: 100,
    availableAdvanceAmount: 425,
    waivedAmount: 50,
    balanceAmount: 700,
  })

  assert.deepEqual(summary, {
    currentChargeAmount: 1_000,
    previousOutstandingAmount: 0,
    previousReferenceAmount: 200,
    interestAmount: 30,
    lateFeeAmount: 20,
    grossAmount: 1_050,
    cashPaidAmount: 200,
    advanceAppliedAmount: 100,
    availableAdvanceAmount: 425,
    paidOrAdvanceAmount: 300,
    waivedAmount: 50,
    netPayable: 700,
  })
  assert.equal(
    summary.grossAmount - summary.paidOrAdvanceAmount - summary.waivedAmount,
    summary.netPayable,
  )
  assert.equal(summary.netPayable, 700, 'unused advance must remain informational')
})

test('adds earlier DG outstanding after a full current-bill advance payment', () => {
  const allocation = resolveBillPdfAmountAllocation({
    hasDgSection: true,
    maintenanceSectionTotal: null,
    mixedDgComponentAmount: 900,
    currentDueBalanceAmount: 0,
    previousOutstandingAmount: 100,
  })
  const summary = resolveDgBillAmountSummary({
    currentChargeAmount: 900,
    previousOutstandingAmount: 100,
    previousReferenceAmount: 0,
    interestAmount: 0,
    lateFeeAmount: 0,
    paidAmount: 900,
    advanceAppliedAmount: 900,
    waivedAmount: 0,
    balanceAmount: allocation.dgSectionBalanceAmount ?? 0,
  })

  assert.equal(allocation.totalPayable, 100)
  assert.equal(summary.grossAmount, 1_000)
  assert.equal(summary.cashPaidAmount, 0)
  assert.equal(summary.advanceAppliedAmount, 900)
  assert.equal(summary.paidOrAdvanceAmount, 900)
  assert.equal(summary.netPayable, 100)
})

test('adds carried-forward DG balance to the current DG bill PDF payable', () => {
  const allocation = resolveBillPdfAmountAllocation({
    hasDgSection: true,
    maintenanceSectionTotal: null,
    mixedDgComponentAmount: 900,
    currentDueBalanceAmount: 900,
    previousOutstandingAmount: 250,
  })
  const summary = resolveDgBillAmountSummary({
    currentChargeAmount: 900,
    previousOutstandingAmount: 250,
    previousReferenceAmount: 0,
    interestAmount: 0,
    lateFeeAmount: 0,
    paidAmount: 0,
    advanceAppliedAmount: 0,
    waivedAmount: 0,
    balanceAmount: allocation.dgSectionBalanceAmount ?? 0,
  })

  assert.equal(summary.grossAmount, 1_150)
  assert.equal(summary.netPayable, 1_150)
  assert.equal(allocation.totalPayable, 1_150)
})

test('prints a mixed legacy CAM and DG total without duplicating the full due balance', () => {
  const allocation = resolveBillPdfAmountAllocation({
    hasDgSection: true,
    maintenanceSectionTotal: 1_000,
    mixedDgComponentAmount: 250,
    currentDueBalanceAmount: 1_250,
    previousOutstandingAmount: 0,
  })

  assert.deepEqual(allocation, {
    dgSectionBalanceAmount: 250,
    totalPayable: 1_250,
  })
  assert.notEqual(allocation.totalPayable, 2_250)
})

test('keeps prior DG debt in the DG section of a mixed legacy PDF', () => {
  const allocation = resolveBillPdfAmountAllocation({
    hasDgSection: true,
    maintenanceSectionTotal: 1_000,
    mixedDgComponentAmount: 250,
    currentDueBalanceAmount: 1_250,
    previousOutstandingAmount: 406,
  })

  assert.deepEqual(allocation, {
    dgSectionBalanceAmount: 656,
    totalPayable: 1_656,
  })
})

test('rounds DG bill figures to paise and guards invalid negative display values', () => {
  const summary = resolveDgBillAmountSummary({
    currentChargeAmount: 100.005,
    previousOutstandingAmount: 0,
    previousReferenceAmount: 10.004,
    interestAmount: Number.NaN,
    lateFeeAmount: -10,
    paidAmount: 20.005,
    advanceAppliedAmount: 50,
    waivedAmount: -1,
    balanceAmount: 80.004,
  })

  assert.deepEqual(summary, {
    currentChargeAmount: 100.01,
    previousOutstandingAmount: 0,
    previousReferenceAmount: 10,
    interestAmount: 0,
    lateFeeAmount: 0,
    grossAmount: 100.01,
    cashPaidAmount: 0,
    advanceAppliedAmount: 20.01,
    availableAdvanceAmount: 0,
    paidOrAdvanceAmount: 20.01,
    waivedAmount: 0,
    netPayable: 80,
  })
})
