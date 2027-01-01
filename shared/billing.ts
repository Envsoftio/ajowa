export const DG_DUE_GENERATION_BATCH_SIZE = 10
export const CAM_DUE_GENERATION_BATCH_SIZE = 10
export const BILL_NOTIFICATION_REQUEST_BATCH_SIZE = 40
export const BILLING_BATCH_MAX_ATTEMPTS = 3

// Keep the decimal precision of the submitted numbers until the final ceiling.
// Number.toString() can also return scientific notation for small readings.
const decimalParts = (value: number) => {
  const [mantissa = '', exponent = '0'] = String(value).split('e')
  const [whole, fraction = ''] = mantissa.split('.')
  return { digits: BigInt(whole + fraction), places: fraction.length - Number(exponent) }
}

export const getMeterConsumption = (opening: number, closing: number) => {
  const start = decimalParts(opening)
  const end = decimalParts(closing)
  const places = Math.max(start.places, end.places, 0)
  const difference =
    end.digits * 10n ** BigInt(places - end.places) -
    start.digits * 10n ** BigInt(places - start.places)
  return Number(String(difference) + 'e-' + places)
}

export const roundMonthlyRateCharge = (quantity: number, rate: number) => {
  const units = decimalParts(quantity)
  const price = decimalParts(rate)
  const product = units.digits * price.digits
  const places = units.places + price.places
  if (places <= 0) return Number(product * 10n ** BigInt(-places))
  const scale = 10n ** BigInt(places)
  return Number((product + scale - 1n) / scale)
}

export const isDgLabel = (label: string) =>
  /\b(dg\s*set|generator|power\s*back\s*up)\b/i.test(label)

type MeterCharge = {
  chargeType?: string | null
  chargeName?: string | null
  label?: string | null
  source?: string | null
  openingReading?: number | null
  closingReading?: number | null
  consumedUnits?: number | null
  ratePerUnit?: number | null
}

// An explicit classification takes priority over legacy hints.
export const isDgMeterCharge = (charge: MeterCharge) =>
  charge.chargeType
    ? charge.chargeType === 'DG_SET'
    : charge.source === 'MONTHLY_DG_METER_CHARGE' ||
      isDgLabel(charge.label ?? '') ||
      isDgLabel(charge.chargeName ?? '')

const meterNumber = (value: number | null | undefined) => {
  if (value == null) return null
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : null
}

// Reprice only unissued readings, never a fixed opening balance.
export const resolveDgMeterCharge = (charge: MeterCharge) => {
  if (charge.source === 'DG_OPENING_BALANCE' || !isDgMeterCharge(charge)) return null
  const rate = meterNumber(charge.ratePerUnit)
  if (rate == null) return null

  const opening = meterNumber(charge.openingReading)
  const closing = meterNumber(charge.closingReading)
  const consumedUnits = opening != null && closing != null
    ? getMeterConsumption(opening, closing)
    : meterNumber(charge.consumedUnits)
  if (consumedUnits == null || consumedUnits < 0) return null
  return {
    chargeType: 'DG_SET' as const,
    consumedUnits,
    amount: roundMonthlyRateCharge(consumedUnits, rate),
  }
}

// Each month is billed in whole rupees, including months left after CAM advance coverage.
export const roundAreaRateChargeAmount = (
  areaSqFt: number,
  ratePerSqFt: number,
  cycleMultiplier = 1,
) => {
  // Match area_sq_ft (2 decimals) and rate_per_sq_ft (4 decimals) so a
  // floating-point residue cannot push a whole monthly charge up by ₹1.
  const areaHundredths = Math.round(areaSqFt * 100)
  const rateTenThousandths = Math.round(ratePerSqFt * 10_000)
  const monthlyRupees = Math.ceil((areaHundredths * rateTenThousandths) / 1_000_000)
  return monthlyRupees * Math.max(1, cycleMultiplier)
}

export const isDgDueDateAfterPeriod = (periodEndDate: string, dueDate: string) =>
  dueDate > periodEndDate

export const getOverdueBalancesByChargeType = (dues: readonly {
  billingPeriodChargeType?: string | null
  balanceAmount: number
  daysOverdue: number
}[]) => {
  const balances = { dgSet: 0, cam: 0, general: 0 }

  for (const due of dues) {
    if (due.daysOverdue <= 0 || due.balanceAmount <= 0) continue
    if (due.billingPeriodChargeType === 'DG_SET') {
      balances.dgSet += due.balanceAmount
    } else if (due.billingPeriodChargeType === 'CAM') {
      balances.cam += due.balanceAmount
    } else {
      balances.general += due.balanceAmount
    }
  }

  return [
    { label: 'DG overdue', amount: balances.dgSet },
    { label: 'CAM overdue', amount: balances.cam },
    { label: 'General overdue', amount: balances.general },
  ].filter((item) => item.amount > 0)
}

type BillingBatchRetryContext = {
  failedAttempt: number
  nextAttempt: number
  maxAttempts: number
  delayMs: number
  error: unknown
}

type BillingBatchRetryOptions = {
  maxAttempts?: number
  wait?: (milliseconds: number) => Promise<void>
  onRetry?: (context: BillingBatchRetryContext) => void | Promise<void>
}

const getBillingBatchErrorStatus = (error: unknown) => {
  const candidate = error as {
    status?: unknown
    statusCode?: unknown
    response?: { status?: unknown }
  }
  const rawStatus =
    candidate?.statusCode ?? candidate?.status ?? candidate?.response?.status
  const status = Number(rawStatus)

  return Number.isInteger(status) && status > 0 ? status : null
}

export const isRetryableBillingBatchError = (error: unknown) => {
  const status = getBillingBatchErrorStatus(error)

  return status == null || status === 408 || status === 425 || status === 429 || status >= 500
}

const isSplittableBillingBatchError = (error: unknown) => {
  const status = getBillingBatchErrorStatus(error)
  return status === 408 || (status != null && status >= 500)
}

export const getBillingBatchRetryDelayMs = (failedAttempt: number) =>
  Math.min(1000 * (2 ** Math.max(0, failedAttempt - 1)), 4000)

const waitForBillingBatchRetry = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds))

export const runBillingBatchWithRetry = async <T>(
  operation: (attempt: number) => Promise<T>,
  options: BillingBatchRetryOptions = {},
) => {
  const maxAttempts = options.maxAttempts ?? BILLING_BATCH_MAX_ATTEMPTS

  if (!Number.isInteger(maxAttempts) || maxAttempts <= 0) {
    throw new RangeError('Billing batch retry attempts must be a positive integer.')
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation(attempt)
    } catch (error) {
      if (attempt >= maxAttempts || !isRetryableBillingBatchError(error)) {
        throw error
      }

      const delayMs = getBillingBatchRetryDelayMs(attempt)
      await options.onRetry?.({
        failedAttempt: attempt,
        nextAttempt: attempt + 1,
        maxAttempts,
        delayMs,
        error,
      })
      await (options.wait ?? waitForBillingBatchRetry)(delayMs)
    }
  }

  throw new Error('Billing batch retry loop ended unexpectedly.')
}

export const runBillingFlatBatchWithRecovery = async <T>(
  flatIds: readonly string[],
  operation: (flatIds: string[]) => Promise<T>,
  onSaved: (result: T, flatIds: readonly string[]) => void | Promise<void>,
  options: BillingBatchRetryOptions & {
    onSplit?: (flatIds: readonly string[]) => void | Promise<void>
  } = {},
): Promise<void> => {
  if (flatIds.length === 0) return

  let result: T
  try {
    result = await runBillingBatchWithRetry(
      () => operation([...flatIds]),
      options,
    )
  } catch (error) {
    if (flatIds.length === 1 || !isSplittableBillingBatchError(error)) {
      throw error
    }

    await options.onSplit?.(flatIds)
    const middle = Math.ceil(flatIds.length / 2)
    await runBillingFlatBatchWithRecovery(flatIds.slice(0, middle), operation, onSaved, options)
    await runBillingFlatBatchWithRecovery(flatIds.slice(middle), operation, onSaved, options)
    return
  }

  await onSaved(result, flatIds)
}

export const chunkBillingRequestIds = (
  ids: readonly string[],
  batchSize: number,
) => {
  if (!Number.isInteger(batchSize) || batchSize <= 0) {
    throw new RangeError('Billing request batch size must be a positive integer.')
  }

  const batches: string[][] = []
  for (let index = 0; index < ids.length; index += batchSize) {
    batches.push(ids.slice(index, index + batchSize))
  }

  return batches
}

export const getDueGenerationFlatIdBatches = (input: {
  chargeType: 'GENERAL' | 'CAM' | 'DG_SET'
  selectedFlatIds: readonly string[]
  availableFlatIds: readonly string[]
}): Array<string[] | undefined> => {
  if (input.chargeType === 'GENERAL') {
    return [
      input.selectedFlatIds.length > 0
        ? [...input.selectedFlatIds]
        : undefined,
    ]
  }

  const targetFlatIds = input.selectedFlatIds.length > 0
    ? input.selectedFlatIds
    : input.availableFlatIds

  return chunkBillingRequestIds(
    targetFlatIds,
    input.chargeType === 'DG_SET'
      ? DG_DUE_GENERATION_BATCH_SIZE
      : CAM_DUE_GENERATION_BATCH_SIZE,
  )
}

type DueGenerationTarget = {
  dueId: string
  flatId: string
}

export const getAdvanceConsumptionDueTargets = <T extends DueGenerationTarget>(
  input: {
    chargeType: 'GENERAL' | 'CAM' | 'DG_SET'
    generatedDues: readonly T[]
    skippedDues: readonly T[]
  },
) => {
  const candidates = input.chargeType === 'DG_SET'
    ? [...input.generatedDues, ...input.skippedDues]
    : [...input.generatedDues]

  return [
    ...new Map(candidates.map((due) => [due.dueId, due])).values(),
  ]
}
