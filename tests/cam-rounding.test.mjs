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

test('T1-202 quarterly CAM matches three rounded monthly bills', () => {
  const [monthly] = chargesForCycle(1)
  const [quarterly] = chargesForCycle(3)
  assert.equal(monthly.amount, 7183)
  assert.equal(quarterly.amount, 21549)
  assert.equal(quarterly.amount, 3 * monthly.amount)
})

test('exact monthly totals stay whole while genuine fractional rupees round up', () => {
  const quarterlyAmount = (area, ratePerSqFt) =>
    resolveChargeBreakdown([{ ...cam, ratePerSqFt }], [], [], 'standard', 'flat', area, {
      cycleMultiplier: 3,
    })[0].amount

  // In floating point, 1000 * 4.03 is 4030.0000000000005.
  assert.equal(quarterlyAmount(1000, 4.03), 4030 * 3)
  assert.equal(quarterlyAmount(1000, 4.0301), 4031 * 3)
  assert.equal(quarterlyAmount(1000.01, 4.03), 4031 * 3)
  assert.equal(quarterlyAmount(10000.01, 0.0001), 2 * 3)
})

test('flat-specific cycles round even small monthly fractions up and preserve fixed charges', () => {
  const dg = { label: 'DG Set', chargeType: 'DG_SET', calculationMethod: 'FIXED', amount: 123.45 }
  const overrides = new Map([['flat', [{ ...cam, cycleMultiplier: 3 }, dg]]])
  const [charge, fixed] = resolveChargeBreakdown([], [], overrides, 'standard', 'flat', 2209)
  assert.equal(charge.amount, 7180 * 3)
  assert.deepEqual(fixed, dg)
  assert.equal(chargesForCycle(3, 2200)[0].amount, 7150 * 3)
})

test('a covered month removes one whole monthly CAM charge from the quarter', () => {
  const coverage = summarizeCamAdvanceCoverage('2027-01-01', '2027-03-31', [
    { coveredFrom: '2027-01-01', coveredUntil: '2027-01-31' },
  ])
  const [charge] = applyCamAdvanceCoverageToChargeBreakdown(chargesForCycle(3), coverage)
  assert.equal(charge.amount, 14366)
  assert.equal(charge.camAdvanceAdjustmentAmount, 7183)
})

test('a rupee advance retains paise after monthly CAM rounding', () => {
  const coverage = summarizeCamAdvanceCoverage('2027-01-01', '2027-03-31', [
    { coveredFrom: '2027-01-01', coveredUntil: '2027-01-31', amount: 7182.5 },
  ])
  const [charge] = applyCamAdvanceCoverageToChargeBreakdown(chargesForCycle(3), coverage)
  assert.equal(charge.amount, 14366.5)
  assert.equal(charge.camAdvanceAdjustmentAmount, 7182.5)
})
