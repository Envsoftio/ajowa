import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applyCamAdvanceCoverageToChargeBreakdown,
  resolveChargeBreakdown,
  summarizeCamAdvanceCoverage,
} from '../server/utils/billing.ts'

const cam = {
  label: 'CAM',
  chargeType: 'CAM',
  calculationMethod: 'AREA_RATE',
  ratePerSqFt: 3.25,
  amount: 3.25,
}

const chargesForCycle = (months, area = 2210) =>
  resolveChargeBreakdown([cam], [], [], 'standard', 'flat', area, { cycleMultiplier: months })

test('T9–T12 CAM rounds ₹6,451.25 × 3 once, avoiding a ₹2 increase', () => {
  assert.equal(chargesForCycle(1, 1985)[0].amount, 6452)
  assert.equal(chargesForCycle(3, 1985)[0].amount, 19354)
})

test('T1 and T2 quarterly CAM avoids a ₹1 increase', () => {
  assert.equal(chargesForCycle(1)[0].amount, 7183)
  assert.equal(chargesForCycle(3)[0].amount, 21548)
  assert.equal(chargesForCycle(3, 2150)[0].amount, 20963)
  assert.equal(chargesForCycle(3, 2190)[0].amount, 21353)
})

test('exact monthly totals stay whole while genuine fractional rupees round up', () => {
  const quarterlyAmount = (area, ratePerSqFt) =>
    resolveChargeBreakdown([{ ...cam, ratePerSqFt }], [], [], 'standard', 'flat', area, {
      cycleMultiplier: 3,
    })[0].amount

  // In floating point, 1000 * 4.03 is 4030.0000000000005.
  assert.equal(quarterlyAmount(1000, 4.03), 4030 * 3)
  assert.equal(quarterlyAmount(1000, 4.0301), 12091)
  assert.equal(quarterlyAmount(1000.01, 4.03), 12091)
  assert.equal(quarterlyAmount(10000.01, 0.0001), 4)
})

test('flat-specific cycles round the cycle total and preserve fixed charges', () => {
  const dg = { label: 'DG Set', chargeType: 'DG_SET', calculationMethod: 'FIXED', amount: 123.45 }
  const overrides = new Map([['flat', [{ ...cam, cycleMultiplier: 3 }, dg]]])
  const [charge, fixed] = resolveChargeBreakdown([], [], overrides, 'standard', 'flat', 2209)
  assert.equal(charge.amount, 21538)
  assert.deepEqual(fixed, dg)
  assert.equal(chargesForCycle(3, 2200)[0].amount, 7150 * 3)
})

test('a covered month leaves two months of CAM rounded together', () => {
  const coverage = summarizeCamAdvanceCoverage('2027-01-01', '2027-03-31', [
    { coveredFrom: '2027-01-01', coveredUntil: '2027-01-31' },
  ])
  const [charge] = applyCamAdvanceCoverageToChargeBreakdown(chargesForCycle(3), coverage)
  assert.equal(charge.amount, 14365)
  assert.equal(charge.camAdvanceAdjustmentAmount, 7183)
})

test('a rupee advance retains paise after quarterly CAM rounding', () => {
  const coverage = summarizeCamAdvanceCoverage('2027-01-01', '2027-03-31', [
    { coveredFrom: '2027-01-01', coveredUntil: '2027-01-31', amount: 7182.5 },
  ])
  const [charge] = applyCamAdvanceCoverageToChargeBreakdown(chargesForCycle(3), coverage)
  assert.equal(charge.amount, 14365.5)
  assert.equal(charge.camAdvanceAdjustmentAmount, 7182.5)
})
