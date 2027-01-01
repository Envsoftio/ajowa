import * as QRCode from 'qrcode'
import { z } from 'zod'
import type { Pool, PoolClient } from 'pg'
import {
  BILL_NOTIFICATION_REQUEST_BATCH_SIZE,
  getMeterConsumption,
  isDgLabel,
  resolveDgMeterCharge,
  roundAreaRateChargeAmount,
} from '~/shared/billing'
import type { ChargeBreakdownItem } from '~/types/domain'
import { AppError } from './errors'
import { camAdvanceCoverageLateralSql } from './cam-advance'
import { getDatabasePool } from './database'
import { normalizeSocietySettings } from './master-data'
import { createPdfBuffer, getSocietyStampImageForPdf } from './pdf'
import { downloadPrivateFile } from './storage'
import {
  getDgBillCurrentChargeLabel,
  resolveBillPdfAmountAllocation,
  resolveDgBillAmountSummary,
  resolveDgBillPreviousReferenceAmount,
} from './dg-bill-amounts'
import {
  disabledDgLateFeePolicy,
  resolveEffectiveLateFeePolicy,
  type DgLateFeePolicy,
} from '../../shared/dg-late-fee'

export const chargeBreakdownItemSchema = z.object({
  label: z.string().trim().min(1).max(200),
  amount: z.coerce.number().nonnegative(),
  chargeType: z.enum(['CAM', 'DG_SET', 'OTHER']).optional(),
  calculationMethod: z.enum(['FIXED', 'AREA_RATE']).optional().default('FIXED'),
  ratePerSqFt: z.coerce.number().positive().optional(),
  areaSqFt: z.coerce.number().positive().optional(),
  cycleMultiplier: z.coerce.number().positive().optional(),
  cycleLabel: z.string().trim().max(80).optional(),
  camAdvanceCoveredMonths: z.coerce.number().int().nonnegative().optional(),
  camAdvanceBilledMonths: z.coerce.number().int().nonnegative().optional(),
  camAdvanceTotalMonths: z.coerce.number().int().positive().optional(),
  camAdvanceAdjustmentAmount: z.coerce.number().nonnegative().optional(),
  camAdvanceNote: z.string().trim().max(200).optional(),
  source: z.string().trim().max(80).optional(),
  electricityType: z.string().trim().max(80).nullable().optional(),
  meterNo: z.string().trim().max(80).nullable().optional(),
  openingReading: z.coerce.number().nonnegative().nullable().optional(),
  closingReading: z.coerce.number().nonnegative().nullable().optional(),
  consumedUnits: z.coerce.number().nonnegative().nullable().optional(),
  ratePerUnit: z.coerce.number().nonnegative().nullable().optional(),
  tariffRateLabel: z.string().trim().max(80).nullable().optional(),
  connectionLoad: z.string().trim().max(80).nullable().optional(),
  state: z.string().trim().max(80).nullable().optional(),
  stateCode: z.string().trim().max(20).nullable().optional(),
  previousOutstanding: z.coerce.number().nonnegative().nullable().optional(),
  interestAmount: z.coerce.number().nonnegative().nullable().optional(),
}).superRefine((item, ctx) => {
  if (item.calculationMethod === 'AREA_RATE' && !item.ratePerSqFt && !item.amount) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['ratePerSqFt'],
      message: 'Area-rate charges require a rate per sq ft.',
    })
  }
})

export const chargeBreakdownSchema = z.array(chargeBreakdownItemSchema).min(1)

export const billingPeriodSchema = z.object({
  label: z.string().trim().min(2).max(200),
  frequency: z.enum(['MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY', 'CUSTOM']),
  chargeType: z.enum(['GENERAL', 'CAM', 'DG_SET']).default('GENERAL'),
  startDate: z.string().date(),
  endDate: z.string().date(),
  dueDate: z.string().date(),
})

export const billingPeriodUpdateSchema = billingPeriodSchema.partial().extend({
  isLocked: z.boolean().optional(),
  lockReason: z.string().trim().max(500).nullable().optional(),
})

export const chargeConfigSchema = z.object({
  graceDays: z.coerce.number().int().nonnegative().default(0),
  lateFeePerDay: z.coerce.number().nonnegative().default(50),
  billingTenure: z
    .enum(['MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY', 'CUSTOM'])
    .default('MONTHLY'),
  excessPaymentHandling: z
    .enum(['KEEP_AS_ADVANCE', 'REFUND', 'MANUAL_REVIEW'])
    .default('KEEP_AS_ADVANCE'),
  defaultCharges: chargeBreakdownSchema.optional().default([]),
  flatTypeCharges: z
    .array(
      z.object({
        flatType: z.string().trim().min(1),
        label: z.string().trim().min(1).optional(),
        charges: chargeBreakdownSchema,
      }),
    )
    .optional()
    .default([]),
  flatOverrideCharges: z
    .array(
      z.object({
        flatId: z.string().uuid(),
        flatNumber: z.string().trim().min(1).optional(),
        blockName: z.string().trim().optional(),
        charges: chargeBreakdownSchema,
      }),
    )
    .optional()
    .default([]),
})

export const dueGenerationSchema = z.object({
  billingPeriodId: z.string().uuid(),
  flatIds: z.array(z.string().uuid()).optional(),
  billDate: z.string().date().optional(),
  expectedDueDate: z.string().date().optional(),
  queueCreatedNotifications: z.boolean().optional().default(true),
})

export const camDueRecomputeSchema = z.object({
  billingPeriodId: z.string().uuid(),
  flatIds: z.array(z.string().uuid()).optional(),
})

export const dueWaiveSchema = z.object({
  waived: z.boolean(),
  reason: z.string().trim().min(2).max(500),
})

export const dueLateFeeCorrectionSchema = z.object({
  dueIds: z.array(z.string().uuid()).min(1).max(500),
  action: z.enum([
    'RECALCULATE_INSTALLMENTS',
    'DEFER',
    'CLEAR_DEFERMENT',
    'WAIVE_AND_CLOSE',
    'REVERSE_LATE_FEE_WAIVER',
  ]),
  penaltyFreeUntil: z.string().date().optional(),
  reason: z.string().trim().min(2).max(500),
}).superRefine((value, ctx) => {
  if (value.action === 'DEFER' && !value.penaltyFreeUntil) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['penaltyFreeUntil'],
      message: 'Choose the date through which late fees are deferred.',
    })
  }
})

export const dueUpdateSchema = z.object({
  dueDate: z.string().date().optional(),
  baseAmount: z.coerce.number().positive().optional(),
  note: z.string().trim().max(500).nullable().optional(),
}).refine((value) => value.dueDate !== undefined || value.baseAmount !== undefined, {
  message: 'Change the due date or base amount before saving.',
})

const dueFilterSchema = z.object({
  search: z.string().trim().max(200).optional(),
  billingPeriodId: z.string().uuid().optional(),
  fromDate: z.string().date().optional(),
  toDate: z.string().date().optional(),
  chargeType: z.enum(['GENERAL', 'CAM', 'DG_SET']).optional(),
  status: z.enum(['OPEN', 'PARTIALLY_PAID', 'PAID', 'OVERDUE', 'WAIVED', 'CANCELLED']).optional(),
  balance: z.enum(['outstanding', 'paid', 'unpaid']).optional(),
  overdue: z.literal('true').optional(),
  advance: z.enum(['covered', 'billable']).optional(),
}).refine(
  (filters) =>
    Object.values(filters).some((value) => value !== undefined && value !== ''),
  {
    message: 'Choose at least one filter before changing due dates in bulk.',
  },
)

export const dueBulkDueDateUpdateSchema = z.object({
  dueIds: z.array(z.string().uuid()).min(1).max(500).optional(),
  filters: dueFilterSchema.optional(),
  dueDate: z.string().date(),
  note: z.string().trim().max(500).nullable().optional(),
}).superRefine((value, ctx) => {
  const hasDueIds = Boolean(value.dueIds?.length)
  const hasFilters = Boolean(value.filters)

  if (hasDueIds === hasFilters) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['dueIds'],
      message: 'Provide either selected due IDs or filters, but not both.',
    })
  }
})

export const dueReminderSchema = z.object({
  dueIds: z.array(z.string().uuid()).min(1).max(500),
  recipientUserIds: z.array(z.string().uuid()).min(1).max(500).optional(),
  recipientRelationshipTypes: z.array(z.enum(['OWNER', 'TENANT', 'FAMILY_MEMBER'])).min(1).max(3).optional(),
})

export const dueBillSendSchema = z.object({
  dueIds: z
    .array(z.string().uuid())
    .min(1)
    .max(
      BILL_NOTIFICATION_REQUEST_BATCH_SIZE,
      `Send at most ${BILL_NOTIFICATION_REQUEST_BATCH_SIZE} bills per request.`,
    ),
  channels: z.array(z.enum(['PUSH', 'EMAIL', 'WHATSAPP', 'IN_APP'])).min(1).max(4).default(['EMAIL']),
})

export type BillingPeriodInput = z.infer<typeof billingPeriodSchema>
export type BillingPeriodUpdateInput = z.infer<typeof billingPeriodUpdateSchema>
export type ChargeConfigInput = z.infer<typeof chargeConfigSchema>
export type DueGenerationInput = z.infer<typeof dueGenerationSchema>
export type CamDueRecomputeInput = z.infer<typeof camDueRecomputeSchema>
export type DueWaiveInput = z.infer<typeof dueWaiveSchema>
export type DueLateFeeCorrectionInput = z.infer<typeof dueLateFeeCorrectionSchema>
export type DueUpdateInput = z.infer<typeof dueUpdateSchema>
export type DueBulkDueDateUpdateInput = z.infer<typeof dueBulkDueDateUpdateSchema>
export type DueReminderInput = z.infer<typeof dueReminderSchema>
export type DueBillSendInput = z.infer<typeof dueBillSendSchema>

export const todayDate = (timeZone = 'Asia/Kolkata') => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date())
  const year = parts.find((part) => part.type === 'year')?.value
  const month = parts.find((part) => part.type === 'month')?.value
  const day = parts.find((part) => part.type === 'day')?.value

  if (!year || !month || !day) {
    return new Date().toISOString().slice(0, 10)
  }

  return `${year}-${month}-${day}`
}

const billingFrequencyMonthMultipliers: Record<string, number> = {
  MONTHLY: 1,
  QUARTERLY: 3,
  HALF_YEARLY: 6,
  YEARLY: 12,
}

const parseBillingDate = (value: string) => new Date(`${value}T00:00:00Z`)

export const getBillingPeriodMonthSpan = (startDate: string, endDate: string) => {
  const start = parseBillingDate(startDate)
  const end = parseBillingDate(endDate)

  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
    return 1
  }

  return Math.max(
    1,
    (end.getUTCFullYear() - start.getUTCFullYear()) * 12 +
      (end.getUTCMonth() - start.getUTCMonth()) +
      1,
  )
}

export const getBillingCycleMultiplier = (period: {
  frequency: string
  start_date?: string
  end_date?: string
  startDate?: string
  endDate?: string
}): number => {
  const configuredMultiplier = billingFrequencyMonthMultipliers[period.frequency]
  if (period.frequency !== 'CUSTOM' && configuredMultiplier != null) {
    return configuredMultiplier
  }

  const startDate = period.start_date ?? period.startDate
  const endDate = period.end_date ?? period.endDate

  if (!startDate || !endDate) {
    return 1
  }

  return getBillingPeriodMonthSpan(startDate, endDate)
}

export const getBillingCycleLabel = (cycleMultiplier: number) =>
  `${cycleMultiplier} ${cycleMultiplier === 1 ? 'month' : 'months'}`

export type DueAmountInput = {
  dueDate: string
  lateFeeStartsOn?: string | null
  baseAmount: number
  paidAmount: number
  waivedAmount: number
  storedStatus: string
}

export type ComputedDueAmounts = {
  lateFeeAmount: number
  totalAmount: number
  balanceAmount: number
  status: import('~/types/domain').DueStatus
}

export type StoredDueAmountInput = DueAmountInput & {
  lateFeeAmount: number
  totalAmount: number
  balanceAmount: number
}

export type DuePaymentEvent = {
  paymentDate: string
  amount: number
}

export type BillingDueAmountInput = DueAmountInput & {
  billingPeriodChargeType?: string | null
  billingPeriodStartDate?: string | null
  billingPeriodEndDate?: string | null
  chargeBreakdown?: readonly ChargeBreakdownItem[]
  manualLateFeeStartsOn?: string | null
  paymentEvents?: readonly DuePaymentEvent[]
}

export type StoredBillingDueAmountInput = BillingDueAmountInput & {
  lateFeeAmount: number
  totalAmount: number
  balanceAmount: number
}

export type BillingDueComputation = ComputedDueAmounts & {
  installmentPlanApplied: boolean
  installmentCount: number
  coveredInstallmentCount: number
  installmentAmount: number
  nextInstallmentDueDate: string | null
  effectiveLateFeeStartsOn: string | null
  penaltyFreeUntilDate: string | null
  lateFeeDays: number
}

export type { DgLateFeePolicy } from '../../shared/dg-late-fee'

const formatBillingDateInput = (date: Date) => date.toISOString().slice(0, 10)

export const addBillingDays = (value: string, days: number) => {
  const date = parseBillingDate(value)
  date.setUTCDate(date.getUTCDate() + days)
  return formatBillingDateInput(date)
}

export const getLateFeeStartDate = (
  dueDate: string,
  graceDays: number,
  lateFeeStartsOn?: string | null,
) => lateFeeStartsOn ?? addBillingDays(dueDate, Math.max(0, graceDays) + 1)

export const getPenaltyFreeUntilDate = (
  dueDate: string,
  graceDays: number,
  lateFeeStartsOn?: string | null,
) => addBillingDays(getLateFeeStartDate(dueDate, graceDays, lateFeeStartsOn), -1)

export const computeLateFee = (
  dueDate: string,
  today: string,
  graceDays: number,
  lateFeePerDay: number,
  lateFeeStartsOn?: string | null,
): number => {
  const start = parseBillingDate(getLateFeeStartDate(dueDate, graceDays, lateFeeStartsOn))
  const now = parseBillingDate(today)
  const diffMs = now.getTime() - start.getTime()
  const diffDays = Math.max(0, Math.floor(diffMs / (1000 * 60 * 60 * 24)) + 1)
  return Math.round(diffDays * lateFeePerDay * 100) / 100
}

export const computeDueAmounts = (
  due: DueAmountInput,
  today: string,
  graceDays: number,
  lateFeePerDay: number,
): ComputedDueAmounts => {
  const lateFeeAmount = computeLateFee(
    due.dueDate,
    today,
    graceDays,
    lateFeePerDay,
    due.lateFeeStartsOn,
  )
  const totalAmount = Math.max(
    0,
    Math.round((due.baseAmount + lateFeeAmount - due.waivedAmount) * 100) / 100,
  )
  const balanceAmount = Math.max(0, Math.round((totalAmount - due.paidAmount) * 100) / 100)
  let status = due.storedStatus as import('~/types/domain').DueStatus

  if (!['WAIVED', 'CANCELLED'].includes(status)) {
    if (balanceAmount <= 0) {
      status = 'PAID'
    } else if (due.paidAmount > 0) {
      status = 'PARTIALLY_PAID'
    } else if (lateFeeAmount > 0) {
      status = 'OVERDUE'
    } else {
      status = 'OPEN'
    }
  }

  return {
    lateFeeAmount,
    totalAmount,
    balanceAmount,
    status,
  }
}

export const resolveDueAmountsForDisplay = (
  due: StoredDueAmountInput,
  today: string,
  graceDays: number,
  lateFeePerDay: number,
): ComputedDueAmounts => {
  if (['PAID', 'WAIVED', 'CANCELLED'].includes(due.storedStatus)) {
    return {
      lateFeeAmount: due.lateFeeAmount,
      totalAmount: due.totalAmount,
      balanceAmount: due.balanceAmount,
      status: due.storedStatus as import('~/types/domain').DueStatus,
    }
  }

  return computeDueAmounts(due, today, graceDays, lateFeePerDay)
}

export const getCamAdvanceAdjustedDueDate = (
  input: {
    dueDate: string
    billingPeriodChargeType: string | null | undefined
    billingPeriodStartDate: string | null | undefined
    billingPeriodEndDate: string | null | undefined
    chargeBreakdown: readonly ChargeBreakdownItem[]
  },
) => {
  if (
    input.billingPeriodChargeType !== 'CAM' ||
    !input.billingPeriodStartDate ||
    !input.billingPeriodEndDate
  ) {
    return input.dueDate
  }

  const advanceCharge = input.chargeBreakdown.find(
    (charge) => Number(charge.camAdvanceAdjustmentAmount ?? 0) > 0,
  )
  const coveredMonths = Math.max(0, Number(advanceCharge?.camAdvanceCoveredMonths ?? 0))
  const totalMonths = Math.max(0, Number(advanceCharge?.camAdvanceTotalMonths ?? 0))

  if (!Number.isFinite(coveredMonths) || coveredMonths <= 0) {
    return input.dueDate
  }

  if (Number.isFinite(totalMonths) && totalMonths > 0 && coveredMonths >= totalMonths) {
    return input.billingPeriodEndDate
  }

  const segments = getBillingPeriodMonthSegments(
    input.billingPeriodStartDate,
    input.billingPeriodEndDate,
  )
  const firstBillableSegment = segments[Math.floor(coveredMonths)]

  if (!firstBillableSegment) {
    return input.billingPeriodEndDate
  }

  return maxBillingDate(input.dueDate, firstBillableSegment.startDate)
}

export const getEffectiveLateFeeTiming = (
  input: {
    dueDate: string
    billingPeriodChargeType?: string | null | undefined
    billingPeriodStartDate?: string | null | undefined
    billingPeriodEndDate?: string | null | undefined
    chargeBreakdown?: readonly ChargeBreakdownItem[]
    lateFeeStartsOn?: string | null | undefined
    manualLateFeeStartsOn?: string | null | undefined
  },
  graceDays: number,
) => {
  const effectiveDueDate = getCamAdvanceAdjustedDueDate({
    dueDate: input.dueDate,
    billingPeriodChargeType: input.billingPeriodChargeType,
    billingPeriodStartDate: input.billingPeriodStartDate,
    billingPeriodEndDate: input.billingPeriodEndDate,
    chargeBreakdown: input.chargeBreakdown ?? [],
  })
  const defaultLateFeeStartsOn = getLateFeeStartDate(effectiveDueDate, graceDays)
  const configuredStarts = [
    input.lateFeeStartsOn,
    input.manualLateFeeStartsOn,
  ].filter((value): value is string => Boolean(value))
  const effectiveLateFeeStartsOn = configuredStarts.reduce<string | null>(
    (latest, value) => {
      const bounded = value >= defaultLateFeeStartsOn
        ? value
        : defaultLateFeeStartsOn
      return latest == null || bounded > latest ? bounded : latest
    },
    null,
  )

  return {
    effectiveDueDate,
    effectiveLateFeeStartsOn,
    penaltyFreeUntilDate: getPenaltyFreeUntilDate(
      effectiveDueDate,
      graceDays,
      effectiveLateFeeStartsOn,
    ),
  }
}

export const getDaysOverdue = (
  dueDate: string,
  today: string,
  graceDays = 0,
  lateFeeStartsOn?: string | null,
): number => {
  const lateFeeStart = parseBillingDate(getLateFeeStartDate(dueDate, graceDays, lateFeeStartsOn))
  const now = parseBillingDate(today)
  const diffMs = now.getTime() - lateFeeStart.getTime()
  return Math.max(0, Math.floor(diffMs / (1000 * 60 * 60 * 24)) + 1)
}

export const mapRowToBillingPeriod = <
  TRow extends {
    id: string
    society_id: string
    label: string
    frequency: string
    charge_type?: string
    start_date: string
    end_date: string
    due_date: string
    is_locked: boolean
    locked_at: string | null
    lock_reason: string | null
    created_at: string
    updated_at: string
    due_count?: string
    draft_due_count?: string
    paid_due_count?: string
    unpaid_due_count?: string
  },
>(
  row: TRow,
) => {
  const result: Record<string, unknown> = {
    id: row.id,
    societyId: row.society_id,
    label: row.label,
    frequency: row.frequency,
    chargeType: row.charge_type ?? 'GENERAL',
    startDate: row.start_date,
    endDate: row.end_date,
    dueDate: row.due_date,
    isLocked: row.is_locked,
    lockedAt: row.locked_at,
    lockReason: row.lock_reason,
    status: row.is_locked ? 'LOCKED' : 'OPEN',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }

  if (row.due_count != null) {
    result.dueCount = Number(row.due_count)
  }

  if (row.draft_due_count != null) {
    result.draftDueCount = Number(row.draft_due_count)
  }

  if (row.paid_due_count != null) {
    result.paidDueCount = Number(row.paid_due_count)
  }

  if (row.unpaid_due_count != null) {
    result.unpaidDueCount = Number(row.unpaid_due_count)
  }

  return result as unknown as import('~/types/domain').BillingPeriod
}

type FlatTypeChargeLookup =
  | ReadonlyMap<string, ChargeBreakdownItem[]>
  | { flatType: string; charges: ChargeBreakdownItem[] }[]

type FlatOverrideChargeLookup =
  | ReadonlyMap<string, ChargeBreakdownItem[]>
  | { flatId: string; charges: ChargeBreakdownItem[] }[]

export const appendChargeLookup = (
  target: Map<string, ChargeBreakdownItem[]>,
  key: string,
  items: ChargeBreakdownItem[],
) => {
  const existing = target.get(key)

  if (existing) {
    existing.push(...items)
  } else {
    target.set(key, [...items])
  }
}

const readFlatTypeCharges = (
  lookup: FlatTypeChargeLookup,
  flatType: string,
) =>
  Array.isArray(lookup)
    ? lookup.find((entry) => entry.flatType === flatType)?.charges
    : lookup.get(flatType)

const readFlatOverrideCharges = (
  lookup: FlatOverrideChargeLookup,
  flatId: string,
) =>
  Array.isArray(lookup)
    ? lookup.find((entry) => entry.flatId === flatId)?.charges
    : lookup.get(flatId)

// Keep legacy meter classification identical in the preview and the generated invoice.
export const getConfiguredChargeItems = (row: {
  charge_name: string
  amount: string
  charge_breakdown: ChargeBreakdownItem[]
  calculation_method: 'FIXED' | 'AREA_RATE'
  rate_per_sq_ft: string | null
}): ChargeBreakdownItem[] => {
  const items = Array.isArray(row.charge_breakdown) && row.charge_breakdown.length
    ? row.charge_breakdown
    : [{ label: row.charge_name, amount: Number(row.amount) }]
  const rate = Number(row.rate_per_sq_ft ?? row.amount)
  return items.map((item) => {
    const charge = { ...item, calculationMethod: row.calculation_method }
    if (row.calculation_method === 'AREA_RATE') {
      return { ...charge, amount: rate, ratePerSqFt: rate }
    }
    if (!charge.chargeType && charge.ratePerUnit != null && isDgLabel(row.charge_name)) {
      charge.chargeType = 'DG_SET'
    }
    return { ...charge, amount: Number(item.amount) }
  })
}

export const resolveChargeBreakdown = (
  defaultCharges: ChargeBreakdownItem[],
  flatTypeCharges: FlatTypeChargeLookup,
  flatOverrideCharges: FlatOverrideChargeLookup,
  flatType: string,
  flatId: string,
  flatAreaSqFt?: number | null,
  options: { cycleMultiplier?: number } = {},
): ChargeBreakdownItem[] => {
  const overrideCharges = readFlatOverrideCharges(flatOverrideCharges, flatId)
  if (overrideCharges) {
    return materializeChargeBreakdown(overrideCharges, flatAreaSqFt, options)
  }

  const typeCharges = readFlatTypeCharges(flatTypeCharges, flatType)
  if (typeCharges) {
    return materializeChargeBreakdown(typeCharges, flatAreaSqFt, options)
  }

  return materializeChargeBreakdown(defaultCharges, flatAreaSqFt, options)
}

export const materializeChargeBreakdown = (
  charges: ChargeBreakdownItem[],
  flatAreaSqFt?: number | null,
  options: { cycleMultiplier?: number } = {},
): ChargeBreakdownItem[] =>
  charges.map((charge) => {
    if (charge.calculationMethod !== 'AREA_RATE') {
      // Previously saved DG readings can still have a fractional amount.
      // Consumption already spans the meter period, so never multiply it by months.
      return { ...charge, ...resolveDgMeterCharge(charge) }
    }

    const ratePerSqFt = charge.ratePerSqFt ?? charge.amount
    const areaSqFt = flatAreaSqFt ?? charge.areaSqFt
    const cycleMultiplier = charge.cycleMultiplier ?? options.cycleMultiplier ?? 1
    const amount = areaSqFt
      ? roundAreaRateChargeAmount(areaSqFt, ratePerSqFt, cycleMultiplier)
      : 0

    const materialized: ChargeBreakdownItem = {
      ...charge,
      calculationMethod: 'AREA_RATE',
      ratePerSqFt,
      amount,
      cycleMultiplier,
      cycleLabel: getBillingCycleLabel(cycleMultiplier),
    }

    if (areaSqFt) {
      materialized.areaSqFt = areaSqFt
    }

    return materialized
  })

export const hasUnresolvedAreaRateCharge = (charges: ChargeBreakdownItem[]) =>
  charges.some((charge) =>
    charge.calculationMethod === 'AREA_RATE' &&
    charge.amount <= 0 &&
    Number(charge.camAdvanceAdjustmentAmount ?? 0) <= 0,
  )

export const isCamCharge = (charge: ChargeBreakdownItem) =>
  charge.chargeType === 'CAM' ||
  charge.calculationMethod === 'AREA_RATE' ||
  /^cam(?:\s+charges?)?$/i.test(charge.label.trim())

export const isDgSetCharge = (charge: ChargeBreakdownItem) =>
  charge.chargeType === 'DG_SET' || isDgLabel(charge.label)

export type BillingMonthSegment = {
  startDate: string
  endDate: string
}

export type CamAdvanceCoverageRange = {
  coveredFrom: string
  coveredUntil: string
  amount?: number | null
}

export type CamAdvanceCoverageSummary = {
  totalMonths: number
  coveredMonths: number
  remainingMonths: number
  remainingRatio: number
  isFullyCovered: boolean
  advanceAmount: number
}

const formatBillingDate = (date: Date) => date.toISOString().slice(0, 10)

const minBillingDate = (a: string, b: string) => (a <= b ? a : b)

const maxBillingDate = (a: string, b: string) => (a >= b ? a : b)

const roundProratedChargeAmount = (value: number) =>
  Math.max(0, Math.round(value * 100) / 100)

const pluralizeMonth = (count: number) => `${count} ${count === 1 ? 'month' : 'months'}`

const getCamAdvanceCoverageNote = (coverage: CamAdvanceCoverageSummary) =>
  coverage.advanceAmount > 0
    ? `Rs. ${coverage.advanceAmount.toFixed(2)} deducted by advance`
    : `${coverage.remainingMonths} of ${coverage.totalMonths} ${coverage.totalMonths === 1 ? 'month' : 'months'} billed; ${pluralizeMonth(coverage.coveredMonths)} covered by advance`

const appendCamAdvanceCoverageNote = (label: string, note: string) => {
  if (label.includes(note)) {
    return label
  }

  return `${label} (${note})`
}

export const getBillingPeriodMonthSegments = (
  startDate: string,
  endDate: string,
): BillingMonthSegment[] => {
  const start = parseBillingDate(startDate)
  const end = parseBillingDate(endDate)

  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
    return [{ startDate, endDate }]
  }

  const segments: BillingMonthSegment[] = []
  let cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1))
  const endMonthStart = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), 1))

  while (cursor <= endMonthStart) {
    const monthStart = formatBillingDate(cursor)
    const monthEnd = formatBillingDate(
      new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 0)),
    )

    segments.push({
      startDate: maxBillingDate(startDate, monthStart),
      endDate: minBillingDate(endDate, monthEnd),
    })

    cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1))
  }

  return segments
}

const getCamAdvanceCoveredMonthCount = (
  chargeBreakdown: readonly ChargeBreakdownItem[],
) =>
  Math.max(
    0,
    ...chargeBreakdown.map((charge) => {
      const coveredMonths = Number(charge.camAdvanceCoveredMonths ?? 0)
      return Number.isFinite(coveredMonths) ? Math.floor(coveredMonths) : 0
    }),
  )

const getInstallmentCheckpointDate = (
  segment: BillingMonthSegment,
  dueDate: string,
  graceDays: number,
) => {
  const segmentDate = parseBillingDate(segment.startDate)
  const originalDueDate = parseBillingDate(dueDate)
  const lastDay = new Date(
    Date.UTC(segmentDate.getUTCFullYear(), segmentDate.getUTCMonth() + 1, 0),
  ).getUTCDate()
  const checkpoint = new Date(
    Date.UTC(
      segmentDate.getUTCFullYear(),
      segmentDate.getUTCMonth(),
      Math.min(originalDueDate.getUTCDate(), lastDay),
    ),
  )

  return addBillingDays(
    formatBillingDate(checkpoint),
    Math.max(0, Math.trunc(graceDays)),
  )
}

const getBillingDateDifference = (startDate: string, endDate: string) =>
  Math.max(
    0,
    Math.floor(
      (parseBillingDate(endDate).getTime() - parseBillingDate(startDate).getTime()) /
      (1000 * 60 * 60 * 24),
    ),
  )

const normalizeDuePaymentEvents = (
  events: readonly DuePaymentEvent[],
  asOfDate: string,
) => {
  const amountByDate = new Map<string, number>()

  for (const event of events) {
    const amount = Number(event.amount)
    if (
      !event.paymentDate ||
      event.paymentDate > asOfDate ||
      !Number.isFinite(amount) ||
      amount <= 0
    ) {
      continue
    }
    amountByDate.set(
      event.paymentDate,
      Math.round(((amountByDate.get(event.paymentDate) ?? 0) + amount) * 100) /
        100,
    )
  }

  return [...amountByDate.entries()]
    .map(([paymentDate, amount]) => ({ paymentDate, amount }))
    .sort((a, b) => a.paymentDate.localeCompare(b.paymentDate))
}

const computeAmountsFromLateFee = (
  due: DueAmountInput,
  lateFeeAmount: number,
): ComputedDueAmounts => {
  const totalAmount = Math.max(
    0,
    Math.round((due.baseAmount + lateFeeAmount - due.waivedAmount) * 100) / 100,
  )
  const balanceAmount = Math.max(
    0,
    Math.round((totalAmount - due.paidAmount) * 100) / 100,
  )
  let status = due.storedStatus as import('~/types/domain').DueStatus

  if (!['WAIVED', 'CANCELLED'].includes(status)) {
    if (balanceAmount <= 0) {
      status = 'PAID'
    } else if (due.paidAmount > 0) {
      status = 'PARTIALLY_PAID'
    } else if (lateFeeAmount > 0) {
      status = 'OVERDUE'
    } else {
      status = 'OPEN'
    }
  }

  return {
    lateFeeAmount,
    totalAmount,
    balanceAmount,
    status,
  }
}

export const computeBillingDueAmounts = (
  due: BillingDueAmountInput,
  today: string,
  graceDays: number,
  lateFeePerDay: number,
): BillingDueComputation => {
  const chargeBreakdown = due.chargeBreakdown ?? []
  const allSegments =
    due.billingPeriodStartDate && due.billingPeriodEndDate
      ? getBillingPeriodMonthSegments(
          due.billingPeriodStartDate,
          due.billingPeriodEndDate,
        )
      : []
  const advanceCoveredMonths = getCamAdvanceCoveredMonthCount(chargeBreakdown)
  const billableSegments = allSegments.slice(
    Math.min(advanceCoveredMonths, allSegments.length),
  )
  const appliesInstallmentPlan =
    due.billingPeriodChargeType === 'CAM' &&
    allSegments.length > 1 &&
    billableSegments.length > 0 &&
    due.paymentEvents !== undefined

  if (!appliesInstallmentPlan) {
    const timing = getEffectiveLateFeeTiming(
      {
        dueDate: due.dueDate,
        billingPeriodChargeType: due.billingPeriodChargeType,
        billingPeriodStartDate: due.billingPeriodStartDate,
        billingPeriodEndDate: due.billingPeriodEndDate,
        chargeBreakdown,
        lateFeeStartsOn: due.lateFeeStartsOn,
        manualLateFeeStartsOn: due.manualLateFeeStartsOn,
      },
      graceDays,
    )
    const computed = computeDueAmounts(
      {
        dueDate: timing.effectiveDueDate,
        lateFeeStartsOn: timing.effectiveLateFeeStartsOn,
        baseAmount: due.baseAmount,
        paidAmount: due.paidAmount,
        waivedAmount: due.waivedAmount,
        storedStatus: due.storedStatus,
      },
      today,
      graceDays,
      lateFeePerDay,
    )

    return {
      ...computed,
      installmentPlanApplied: false,
      installmentCount: 1,
      coveredInstallmentCount: computed.balanceAmount <= 0 ? 1 : 0,
      installmentAmount: due.baseAmount,
      nextInstallmentDueDate:
        computed.balanceAmount > 0 ? timing.penaltyFreeUntilDate : null,
      effectiveLateFeeStartsOn: timing.effectiveLateFeeStartsOn,
      penaltyFreeUntilDate: timing.penaltyFreeUntilDate,
      lateFeeDays: getDaysOverdue(
        timing.effectiveDueDate,
        today,
        graceDays,
        timing.effectiveLateFeeStartsOn,
      ),
    }
  }

  const installmentCount = billableSegments.length
  const thresholds = billableSegments.map((segment, index) => ({
    checkpointDate: getInstallmentCheckpointDate(
      segment,
      due.dueDate,
      graceDays,
    ),
    principalThreshold:
      index === installmentCount - 1
        ? Math.round(due.baseAmount * 100) / 100
        : Math.round(
            (due.baseAmount * (index + 1) / installmentCount) * 100,
          ) / 100,
  }))
  const paymentEvents = normalizeDuePaymentEvents(due.paymentEvents ?? [], today)
  const coverageDates: Array<string | null> = Array(installmentCount).fill(null)
  let cumulativePaid = 0
  let nextThresholdIndex = 0

  for (const event of paymentEvents) {
    cumulativePaid = Math.round((cumulativePaid + event.amount) * 100) / 100
    while (
      nextThresholdIndex < thresholds.length &&
      cumulativePaid + 0.001 >= thresholds[nextThresholdIndex]!.principalThreshold
    ) {
      coverageDates[nextThresholdIndex] = event.paymentDate
      nextThresholdIndex += 1
    }
  }

  const configuredStartFloor = [
    due.lateFeeStartsOn,
    due.manualLateFeeStartsOn,
  ].filter((value): value is string => Boolean(value))
    .sort()
    .at(-1) ?? null
  const intervals = thresholds.flatMap((threshold, index) => {
    const scheduledStart = addBillingDays(threshold.checkpointDate, 1)
    const startDate = configuredStartFloor
      ? maxBillingDate(scheduledStart, configuredStartFloor)
      : scheduledStart
    const coverageDate = coverageDates[index]
    const endDate = coverageDate
      ? minBillingDate(addBillingDays(coverageDate, -1), today)
      : today

    return startDate <= endDate ? [{ startDate, endDate }] : []
  }).sort((a, b) => a.startDate.localeCompare(b.startDate))
  const mergedIntervals: Array<{ startDate: string; endDate: string }> = []

  for (const interval of intervals) {
    const previous = mergedIntervals.at(-1)
    if (
      previous &&
      interval.startDate <= addBillingDays(previous.endDate, 1)
    ) {
      previous.endDate = maxBillingDate(previous.endDate, interval.endDate)
    } else {
      mergedIntervals.push({ ...interval })
    }
  }

  const lateFeeDays = mergedIntervals.reduce(
    (sum, interval) =>
      sum + getBillingDateDifference(interval.startDate, interval.endDate) + 1,
    0,
  )
  const lateFeeAmount =
    Math.round(lateFeeDays * Math.max(0, lateFeePerDay) * 100) / 100
  const computed = computeAmountsFromLateFee(due, lateFeeAmount)
  const coveredInstallmentCount = coverageDates.filter(Boolean).length
  const nextInstallment = thresholds[coveredInstallmentCount] ?? null
  const nextScheduledLateFeeStart = nextInstallment
    ? addBillingDays(nextInstallment.checkpointDate, 1)
    : null
  const effectiveLateFeeStartsOn =
    nextScheduledLateFeeStart && configuredStartFloor
      ? maxBillingDate(nextScheduledLateFeeStart, configuredStartFloor)
      : nextScheduledLateFeeStart

  return {
    ...computed,
    installmentPlanApplied: true,
    installmentCount,
    coveredInstallmentCount,
    installmentAmount:
      Math.round((due.baseAmount / installmentCount) * 100) / 100,
    nextInstallmentDueDate: nextInstallment?.checkpointDate ?? null,
    effectiveLateFeeStartsOn,
    penaltyFreeUntilDate: effectiveLateFeeStartsOn
      ? addBillingDays(effectiveLateFeeStartsOn, -1)
      : null,
    lateFeeDays,
  }
}

export const computeDgAwareBillingDueAmounts = (
  due: BillingDueAmountInput,
  today: string,
  graceDays: number,
  lateFeePerDay: number,
  dgLateFeePolicy: DgLateFeePolicy = disabledDgLateFeePolicy,
): BillingDueComputation => {
  if (due.billingPeriodChargeType !== 'DG_SET') {
    return computeBillingDueAmounts(due, today, graceDays, lateFeePerDay)
  }

  const effectivePolicy = resolveEffectiveLateFeePolicy({
    chargeType: 'DG_SET',
    graceDays,
    lateFeePerDay,
    dgPolicy: dgLateFeePolicy,
  })
  const computed = computeBillingDueAmounts(
    due,
    today,
    effectivePolicy.graceDays,
    effectivePolicy.lateFeePerDay,
  )

  if (dgLateFeePolicy.dgLateFeeEnabled) {
    return computed
  }

  return {
    ...computed,
    nextInstallmentDueDate: null,
    effectiveLateFeeStartsOn: null,
    penaltyFreeUntilDate: null,
  }
}

export const resolveBillingDueAmountsForDisplay = (
  due: StoredBillingDueAmountInput,
  today: string,
  graceDays: number,
  lateFeePerDay: number,
): BillingDueComputation => {
  const computed = computeBillingDueAmounts(
    due,
    today,
    graceDays,
    lateFeePerDay,
  )

  if (!['PAID', 'WAIVED', 'CANCELLED'].includes(due.storedStatus)) {
    return computed
  }

  return {
    ...computed,
    lateFeeAmount: due.lateFeeAmount,
    totalAmount: due.totalAmount,
    balanceAmount: due.balanceAmount,
    status: due.storedStatus as import('~/types/domain').DueStatus,
  }
}

export const resolveDgAwareBillingDueAmountsForDisplay = (
  due: StoredBillingDueAmountInput,
  today: string,
  graceDays: number,
  lateFeePerDay: number,
  dgLateFeePolicy: DgLateFeePolicy = disabledDgLateFeePolicy,
): BillingDueComputation => {
  if (due.billingPeriodChargeType !== 'DG_SET') {
    return resolveBillingDueAmountsForDisplay(
      due,
      today,
      graceDays,
      lateFeePerDay,
    )
  }

  const computed = computeDgAwareBillingDueAmounts(
    due,
    today,
    graceDays,
    lateFeePerDay,
    dgLateFeePolicy,
  )

  if (!['PAID', 'WAIVED', 'CANCELLED'].includes(due.storedStatus)) {
    return computed
  }

  return {
    ...computed,
    lateFeeAmount: due.lateFeeAmount,
    totalAmount: due.totalAmount,
    balanceAmount: due.balanceAmount,
    status: due.storedStatus as import('~/types/domain').DueStatus,
  }
}

export const getVerifiedDuePaymentEvents = async (
  queryable: Pool | PoolClient,
  dueIds: readonly string[],
) => {
  const uniqueDueIds = [...new Set(dueIds)].filter(Boolean)
  const eventsByDueId = new Map<string, DuePaymentEvent[]>()
  if (uniqueDueIds.length === 0) return eventsByDueId

  const result = await queryable.query<{
    maintenance_due_id: string
    payment_date: string
    amount: string
  }>(
    `
      select
        pa.maintenance_due_id,
        p.payment_date::text,
        sum(pa.allocated_amount)::text as amount
      from payment_allocations pa
      inner join payments p on p.id = pa.payment_id
      where pa.maintenance_due_id = any($1::uuid[])
        and p.status = 'VERIFIED'
      group by pa.maintenance_due_id, p.payment_date
      order by pa.maintenance_due_id, p.payment_date
    `,
    [uniqueDueIds],
  )

  for (const row of result.rows) {
    const events = eventsByDueId.get(row.maintenance_due_id) ?? []
    events.push({
      paymentDate: row.payment_date,
      amount: Number(row.amount),
    })
    eventsByDueId.set(row.maintenance_due_id, events)
  }

  return eventsByDueId
}

export const summarizeCamAdvanceCoverage = (
  periodStartDate: string,
  periodEndDate: string,
  coverages: CamAdvanceCoverageRange[],
): CamAdvanceCoverageSummary => {
  const segments = getBillingPeriodMonthSegments(periodStartDate, periodEndDate)
  const totalMonths = Math.max(1, segments.length)
  const coveredMonths = segments.filter((segment) =>
    coverages.some(
      (coverage) =>
        coverage.coveredFrom <= segment.startDate &&
        coverage.coveredUntil >= segment.endDate,
    ),
  ).length
  const remainingMonths = Math.max(0, totalMonths - coveredMonths)
  const advanceAmount = roundProratedChargeAmount(
    coverages.reduce((sum, coverage) => sum + Number(coverage.amount ?? 0), 0),
  )

  return {
    totalMonths,
    coveredMonths,
    remainingMonths,
    remainingRatio: remainingMonths / totalMonths,
    isFullyCovered: coveredMonths >= totalMonths,
    advanceAmount,
  }
}

export const applyCamAdvanceCoverageToChargeBreakdown = (
  charges: ChargeBreakdownItem[],
  coverage: CamAdvanceCoverageSummary,
  options: {
    flatAreaSqFt?: number | null
    treatUnclassifiedChargesAsCam?: boolean
  } = {},
): ChargeBreakdownItem[] => {
  if (coverage.coveredMonths <= 0 && coverage.advanceAmount <= 0) {
    return charges.map((charge) => ({ ...charge }))
  }

  const shouldApplyAdvanceAmount = coverage.advanceAmount > 0
  const shouldDeductCharge = (charge: ChargeBreakdownItem) => {
    const isExplicitNonCamCharge =
      charge.chargeType === 'DG_SET' ||
      charge.chargeType === 'OTHER' ||
      isDgSetCharge(charge)

    return isCamCharge(charge) ||
      (options.treatUnclassifiedChargesAsCam && !isExplicitNonCamCharge)
  }

  if (shouldApplyAdvanceAmount) {
    let remainingAdvanceAmount = coverage.advanceAmount
    const camAdvanceNote = getCamAdvanceCoverageNote(coverage)

    return charges
      .map((charge) => {
        if (!shouldDeductCharge(charge)) {
          return { ...charge }
        }

        const originalAmount = Number(charge.amount ?? 0)
        const adjustmentAmount = roundProratedChargeAmount(
          Math.min(originalAmount, remainingAdvanceAmount),
        )
        remainingAdvanceAmount = roundProratedChargeAmount(remainingAdvanceAmount - adjustmentAmount)
        const amount = roundProratedChargeAmount(originalAmount - adjustmentAmount)

        const adjustedCharge: ChargeBreakdownItem = {
          ...charge,
          label: appendCamAdvanceCoverageNote(charge.label, camAdvanceNote),
          amount,
          camAdvanceCoveredMonths: coverage.coveredMonths,
          camAdvanceBilledMonths: coverage.remainingMonths,
          camAdvanceTotalMonths: coverage.totalMonths,
          camAdvanceAdjustmentAmount: adjustmentAmount,
          camAdvanceNote,
        }

        return amount <= 0 && adjustmentAmount <= 0 ? null : adjustedCharge
      })
      .filter((charge): charge is ChargeBreakdownItem => Boolean(charge))
  }

  return charges
    .map((charge) => {
      if (!shouldDeductCharge(charge)) {
        return { ...charge }
      }

      const originalAmount = Number(charge.amount ?? 0)
      const ratePerSqFt = charge.ratePerSqFt ?? charge.amount
      const areaSqFt = charge.areaSqFt ?? options.flatAreaSqFt
      const camAdvanceNote = getCamAdvanceCoverageNote(coverage)
      if (coverage.remainingMonths <= 0) {
        return {
          ...charge,
          label: appendCamAdvanceCoverageNote(charge.label, camAdvanceNote),
          amount: 0,
          camAdvanceCoveredMonths: coverage.coveredMonths,
          camAdvanceBilledMonths: coverage.remainingMonths,
          camAdvanceTotalMonths: coverage.totalMonths,
          camAdvanceAdjustmentAmount: originalAmount,
          camAdvanceNote,
        }
      }

      if (charge.calculationMethod === 'AREA_RATE' && !areaSqFt) {
        return {
          ...charge,
          label: appendCamAdvanceCoverageNote(charge.label, camAdvanceNote),
          amount: 0,
          cycleMultiplier: coverage.remainingMonths,
          cycleLabel: getBillingCycleLabel(coverage.remainingMonths),
          camAdvanceCoveredMonths: coverage.coveredMonths,
          camAdvanceBilledMonths: coverage.remainingMonths,
          camAdvanceTotalMonths: coverage.totalMonths,
          camAdvanceAdjustmentAmount: originalAmount,
          camAdvanceNote,
        }
      }

      const amount =
        charge.calculationMethod === 'AREA_RATE' && areaSqFt
          ? roundAreaRateChargeAmount(areaSqFt, ratePerSqFt, coverage.remainingMonths)
          : roundProratedChargeAmount(Number(charge.amount ?? 0) * coverage.remainingRatio)

      if (amount <= 0) {
        return null
      }

      return {
        ...charge,
        label: appendCamAdvanceCoverageNote(charge.label, camAdvanceNote),
        amount,
        cycleMultiplier: coverage.remainingMonths,
        cycleLabel: getBillingCycleLabel(coverage.remainingMonths),
        camAdvanceCoveredMonths: coverage.coveredMonths,
        camAdvanceBilledMonths: coverage.remainingMonths,
        camAdvanceTotalMonths: coverage.totalMonths,
        camAdvanceAdjustmentAmount: roundProratedChargeAmount(originalAmount - amount),
        camAdvanceNote,
      }
    })
    .filter((charge): charge is ChargeBreakdownItem => Boolean(charge))
}

export const removeChargesOverriddenByPeriod = (
  baseCharges: ChargeBreakdownItem[],
  periodCharges: ChargeBreakdownItem[],
) => {
  const hasPeriodCam = periodCharges.some(isCamCharge)
  const hasPeriodDgSet = periodCharges.some(isDgSetCharge)

  if (!hasPeriodCam && !hasPeriodDgSet) {
    return baseCharges
  }

  return baseCharges.filter(
    (charge) =>
      !(hasPeriodCam && isCamCharge(charge)) &&
      !(hasPeriodDgSet && isDgSetCharge(charge)),
  )
}

type MaintenanceBillAccess = {
  societyId?: string
  userId?: string
  isStaff?: boolean
  client?: PoolClient
}

type MaintenanceBillDueRow = {
  id: string
  invoice_sequence_number: string
  society_id: string
  society_code: string
  society_name: string
  registration_number: string | null
  society_address: string
  contact_email: string | null
  contact_phone: string | null
  settings: Record<string, unknown> | null
  billing_period_id: string
  billing_period_label: string
  billing_period_charge_type: string
  origin: string
  period_start_date: string
  period_end_date: string
  due_date: string
  late_fee_starts_on: string | null
  manual_late_fee_starts_on: string | null
  cam_payment_arrangement_id: string | null
  flat_id: string
  flat_number: string
  block_name: string
  unit_type: string
  area_sq_ft: string | null
  base_amount: string
  late_fee_amount: string
  waived_amount: string
  paid_amount: string
  total_amount: string
  balance_amount: string
  status: string
  charge_breakdown: unknown
  generated_at: string
  billing_contact_name: string | null
  billing_contact_email: string | null
  billing_contact_mobile: string | null
  bank_accounts: unknown
  bank_name: string | null
  account_name: string | null
  account_number: string | null
  ifsc_code: string | null
  branch_name: string | null
  upi_id: string | null
  payment_qr_storage_object_key: string | null
  payment_qr_mime_type: string | null
  cam_advance_coverage_id: string | null
  cam_advance_covered_from: string | null
  cam_advance_paid_until: string | null
  cam_advance_amount: string | null
}

type PreviousDueRow = {
  id: string
  due_date: string
  late_fee_starts_on: string | null
  manual_late_fee_starts_on: string | null
  billing_period_charge_type: string
  billing_period_start_date: string
  billing_period_end_date: string
  charge_breakdown: unknown
  base_amount: string
  waived_amount: string
  paid_amount: string
  status: string
}

export const roundBillMoney = (value: number) => Math.round(value * 100) / 100

const formatBillPlainNumber = (value: number) =>
  new Intl.NumberFormat('en-IN', {
    maximumFractionDigits: 2,
  }).format(value)

const parseBillDate = (value: string | null | undefined) => {
  if (!value) return null

  const date = new Date(value.length === 10 ? `${value}T00:00:00` : value)
  return Number.isNaN(date.getTime()) ? null : date
}

const formatDgBillDate = (value: string | null | undefined) =>
  value
    ? new Date(value.length === 10 ? `${value}T00:00:00` : value).toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      })
    : '-'

const formatInvoiceDate = (value: string | null | undefined) => {
  const date = parseBillDate(value)
  if (!date) return '-'

  const day = String(date.getDate()).padStart(2, '0')
  const month = date.toLocaleDateString('en-GB', { month: 'short' })
  const year = String(date.getFullYear()).slice(-2)
  return `${day}-${month}-${year}`
}

const formatInvoicePeriodDate = (value: string | null | undefined) => {
  const date = parseBillDate(value)
  if (!date) return '-'

  const month = date.toLocaleDateString('en-GB', { month: 'short' })
  const year = String(date.getFullYear()).slice(-2)
  return `${month} ${year}`
}

const formatInvoicePeriodLabel = (row: MaintenanceBillDueRow) =>
  `${formatInvoicePeriodDate(row.period_start_date)} to ${formatInvoicePeriodDate(row.period_end_date)}`

export const formatBillPayableAmount = (value: number) =>
  new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(roundBillMoney(value))

const formatInvoiceAmount = formatBillPayableAmount

const formatInvoiceCurrency = (value: number) => `₹ ${formatInvoiceAmount(value)}`

const smallNumberWords = [
  'Zero',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
]

const tensNumberWords = [
  '',
  '',
  'Twenty',
  'Thirty',
  'Forty',
  'Fifty',
  'Sixty',
  'Seventy',
  'Eighty',
  'Ninety',
]

const numberBelowHundredToWords = (value: number): string => {
  if (value < 20) {
    return smallNumberWords[value] ?? ''
  }

  const tens = Math.floor(value / 10)
  const ones = value % 10
  return [tensNumberWords[tens], ones ? smallNumberWords[ones] : ''].filter(Boolean).join(' ')
}

const numberToIndianWords = (value: number): string => {
  if (value === 0) return 'Zero'

  const scales = [
    { value: 10000000, label: 'Crore' },
    { value: 100000, label: 'Lakh' },
    { value: 1000, label: 'Thousand' },
    { value: 100, label: 'Hundred' },
  ]
  const words: string[] = []
  let remainder = value

  for (const scale of scales) {
    const count = Math.floor(remainder / scale.value)
    if (count > 0) {
      words.push(`${numberToIndianWords(count)} ${scale.label}`)
      remainder %= scale.value
    }
  }

  if (remainder > 0) {
    words.push(numberBelowHundredToWords(remainder))
  }

  return words.join(' ')
}

const formatInrAmountInWords = (value: number) => {
  const absoluteValue = Math.abs(roundBillMoney(value))
  const rupees = Math.floor(absoluteValue)
  const paise = Math.round((absoluteValue - rupees) * 100)
  const rupeeWords = numberToIndianWords(rupees)

  if (paise > 0) {
    return `INR ${rupeeWords} and Paise ${numberToIndianWords(paise)}\nOnly`
  }

  return `INR ${rupeeWords}\nOnly`
}

const getOrdinalDay = (value: string | null | undefined) => {
  const date = parseBillDate(value)
  const day = date?.getDate() ?? 10
  const suffix = day % 100 >= 11 && day % 100 <= 13
    ? 'th'
    : day % 10 === 1
      ? 'st'
      : day % 10 === 2
        ? 'nd'
        : day % 10 === 3
          ? 'rd'
          : 'th'

  return `${day}${suffix}`
}

const sanitizeBillFileSegment = (value: string) =>
  value
    .trim()
    .replace(/[^a-z0-9._-]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120)

type SocietyBankAccountForPdf = {
  bankName: string
  accountName: string
  accountNumber: string
  ifscCode: string
  branchName: string | null
  upiId: string | null
}

const normalizeSocietyBankAccounts = (value: unknown): SocietyBankAccountForPdf[] => {
  let raw = value

  if (typeof value === 'string') {
    try {
      raw = JSON.parse(value)
    } catch {
      return []
    }
  }

  if (!Array.isArray(raw)) {
    return []
  }

  return raw
    .map((item) => {
      if (!item || typeof item !== 'object') {
        return null
      }

      const row = item as Record<string, unknown>
      const bankName = typeof row.bankName === 'string' ? row.bankName.trim() : ''
      const accountName = typeof row.accountName === 'string' ? row.accountName.trim() : ''
      const accountNumber = typeof row.accountNumber === 'string' ? row.accountNumber.trim() : ''
      const ifscCode = typeof row.ifscCode === 'string' ? row.ifscCode.trim() : ''
      const branchName = typeof row.branchName === 'string' ? row.branchName.trim() : null
      const upiId = typeof row.upiId === 'string' ? row.upiId.trim() : null

      if (!bankName || !accountName || !accountNumber || !ifscCode) {
        return null
      }

      return { bankName, accountName, accountNumber, ifscCode, branchName, upiId }
    })
    .filter((account): account is SocietyBankAccountForPdf => Boolean(account))
}

const getSocietyBankAccountsForPdf = (
  due: MaintenanceBillDueRow,
): SocietyBankAccountForPdf[] => {
  const bankAccounts = normalizeSocietyBankAccounts(due.bank_accounts)
  if (bankAccounts.length > 0) {
    return bankAccounts
  }

  if (!due.bank_name) {
    return []
  }

  if (!due.account_number || !due.ifsc_code) {
    return []
  }

  return [{
    bankName: due.bank_name,
    accountName: due.account_name ?? due.society_name,
    accountNumber: due.account_number,
    ifscCode: due.ifsc_code,
    branchName: due.branch_name,
    upiId: due.upi_id,
  }]
}

const normalizeBillChargeBreakdown = (
  value: unknown,
  fallbackAmount: number,
): ChargeBreakdownItem[] => {
  if (!Array.isArray(value)) {
    return [{ label: 'Maintenance Charges', amount: fallbackAmount }]
  }

  const charges = value
    .map((item) => {
      if (!item || typeof item !== 'object') {
        return null
      }
      const source = item as Record<string, unknown>
      const label = String(source.label ?? '').trim()
      const amount = Number(source.amount ?? 0)
      if (!label || !Number.isFinite(amount)) {
        return null
      }

      const charge: ChargeBreakdownItem = {
        label,
        amount,
      }

      if (source.chargeType === 'CAM' || source.chargeType === 'DG_SET' || source.chargeType === 'OTHER') {
        charge.chargeType = source.chargeType
      }

      if (source.calculationMethod === 'AREA_RATE') {
        charge.calculationMethod = 'AREA_RATE'
      } else if (source.calculationMethod === 'FIXED') {
        charge.calculationMethod = 'FIXED'
      }

      const copyStringField = <TKey extends keyof ChargeBreakdownItem>(field: TKey) => {
        const rawValue = source[field]
        if (typeof rawValue === 'string') {
          const trimmed = rawValue.trim()
          if (trimmed) {
            ;(charge as Record<string, unknown>)[field] = trimmed
          }
        }
      }

      const copyNumberField = <TKey extends keyof ChargeBreakdownItem>(field: TKey) => {
        if (source[field] != null && Number.isFinite(Number(source[field]))) {
          ;(charge as Record<string, unknown>)[field] = Number(source[field])
        }
      }

      copyStringField('source')
      copyStringField('electricityType')
      copyStringField('meterNo')
      copyStringField('tariffRateLabel')
      copyStringField('connectionLoad')
      copyStringField('state')
      copyStringField('stateCode')
      copyStringField('camAdvanceNote')
      copyNumberField('openingReading')
      copyNumberField('closingReading')
      copyNumberField('consumedUnits')
      copyNumberField('ratePerUnit')
      copyNumberField('previousOutstanding')
      copyNumberField('interestAmount')
      copyNumberField('camAdvanceCoveredMonths')
      copyNumberField('camAdvanceBilledMonths')
      copyNumberField('camAdvanceTotalMonths')
      copyNumberField('camAdvanceAdjustmentAmount')

      if (source.ratePerSqFt != null && Number.isFinite(Number(source.ratePerSqFt))) {
        charge.ratePerSqFt = Number(source.ratePerSqFt)
      }
      if (source.areaSqFt != null && Number.isFinite(Number(source.areaSqFt))) {
        charge.areaSqFt = Number(source.areaSqFt)
      }
      if (source.cycleMultiplier != null && Number.isFinite(Number(source.cycleMultiplier))) {
        charge.cycleMultiplier = Number(source.cycleMultiplier)
      }
      if (typeof source.cycleLabel === 'string' && source.cycleLabel.trim()) {
        charge.cycleLabel = source.cycleLabel.trim()
      }

      return charge
    })
    .filter((item): item is ChargeBreakdownItem => Boolean(item))

  return charges.length > 0 ? charges : [{ label: 'Maintenance Charges', amount: fallbackAmount }]
}

type MaintenanceBillDocumentType = 'CAM' | 'DG' | 'DUES'

export const buildMaintenanceBillNumber = (
  row: Pick<MaintenanceBillDueRow, 'society_code' | 'period_start_date' | 'invoice_sequence_number'>,
  documentType: MaintenanceBillDocumentType,
) => {
  const periodCode = row.period_start_date.replaceAll('-', '').slice(0, 6)
  const invoiceSerial = String(row.invoice_sequence_number).padStart(6, '0')
  return sanitizeBillFileSegment(
    `${row.society_code}-BILL-${periodCode}-${documentType}-${invoiceSerial}`,
  ).toUpperCase()
}

const getBillTypeCode = (charges: ChargeBreakdownItem[]) => {
  const hasCam = charges.some(isCamCharge)
  const hasDgSet = charges.some(isDgSetCharge)

  if (hasCam && hasDgSet) {
    return 'CAM_DG'
  }

  if (hasCam) {
    return 'CAM'
  }

  if (hasDgSet) {
    return 'DG_SET'
  }

  return 'DUES'
}

const sumBillCharges = (charges: ChargeBreakdownItem[]) =>
  roundBillMoney(charges.reduce((sum, charge) => sum + Number(charge.amount ?? 0), 0))

const sumBillCamAdvanceAdjustments = (charges: ChargeBreakdownItem[]) =>
  roundBillMoney(
    charges.reduce((sum, charge) => sum + Number(charge.camAdvanceAdjustmentAmount ?? 0), 0),
  )

const formatBillMonthCount = (value: number) =>
  `${formatBillPlainNumber(value)} ${value === 1 ? 'month' : 'months'}`

const getBillCamAdvanceSummaryText = (charges: ChargeBreakdownItem[]) => {
  const advanceCharge = charges.find((charge) => Number(charge.camAdvanceAdjustmentAmount ?? 0) > 0)
  if (!advanceCharge) return null

  const coveredMonths = Number(advanceCharge.camAdvanceCoveredMonths ?? 0)
  const billedMonths = Number(advanceCharge.camAdvanceBilledMonths ?? 0)
  const totalMonths = Number(advanceCharge.camAdvanceTotalMonths ?? 0)

  if (coveredMonths > 0 && totalMonths > 0) {
    const billedText = billedMonths > 0 ? `${formatBillMonthCount(billedMonths)} billed` : 'no months billed'
    return `${formatBillMonthCount(coveredMonths)} advance paid; ${billedText} of ${formatBillMonthCount(totalMonths)}`
  }

  return advanceCharge.camAdvanceNote ?? null
}

const getCompactFlatNumber = (row: MaintenanceBillDueRow) => {
  const block = row.block_name.trim()
  const flat = row.flat_number.trim()

  if (!block) return flat
  if (flat.toLowerCase().includes(block.toLowerCase())) return flat

  return `${block}_${flat}`
}

const buildMaintenanceBillFileName = (row: MaintenanceBillDueRow, charges: ChargeBreakdownItem[]) => {
  const periodCode = row.period_start_date.replaceAll('-', '').slice(0, 6)
  const flatCode = sanitizeBillFileSegment(getCompactFlatNumber(row)).toUpperCase()
  const billType = getBillTypeCode(charges)

  return sanitizeBillFileSegment(`${flatCode}_${periodCode}_${billType}`).toUpperCase()
}

export const buildUpiPaymentPayload = (row: MaintenanceBillDueRow, amount: number, billNumber: string) => {
  if (!row.upi_id) return null

  const params = new URLSearchParams({
    pa: row.upi_id,
    pn: row.account_name ?? row.society_name,
    cu: 'INR',
    tn: billNumber,
  })

  if (amount > 0) {
    params.set('am', amount.toFixed(2))
  }

  return `upi://pay?${params.toString()}`
}

const normalizePdfImageMimeType = (mimeType: string) =>
  mimeType === 'image/jpg' || mimeType === 'image/pjpeg'
    ? 'image/jpeg'
    : mimeType

const getUploadedPaymentQrImageForPdf = async (row: MaintenanceBillDueRow) => {
  if (!row.payment_qr_storage_object_key || !row.payment_qr_mime_type) {
    return null
  }

  const mimeType = normalizePdfImageMimeType(row.payment_qr_mime_type)

  if (!['image/png', 'image/jpeg'].includes(mimeType)) {
    return null
  }

  try {
    const blob = await downloadPrivateFile({
      storageTargetKey: 'qr_images',
      storageObjectKey: row.payment_qr_storage_object_key,
    })
    const buffer = Buffer.from(await blob.arrayBuffer())

    if (buffer.length === 0) {
      return null
    }

    return `data:${mimeType};base64,${buffer.toString('base64')}`
  } catch (error) {
    console.warn(
      JSON.stringify({
        level: 'warn',
        message: 'Unable to load society payment QR image for bill PDF.',
        societyId: row.society_id,
        storageObjectKey: row.payment_qr_storage_object_key,
        cause: error instanceof Error ? error.message : String(error),
      }),
    )
    return null
  }
}

export const getMaintenanceBillData = async (
  dueId: string,
  access: MaintenanceBillAccess = {},
) => {
  const params: unknown[] = [dueId]
  const filters = ['md.id = $1']

  if (access.societyId) {
    params.push(access.societyId)
    filters.push(`md.society_id = $${params.length}`)
  }

  if (access.userId && !access.isStaff) {
    params.push(access.userId)
    filters.push(
      `exists (
        select 1
        from flat_residents fr_access
        where fr_access.flat_id = md.flat_id
          and fr_access.user_id = $${params.length}
          and fr_access.is_active = true
      )`,
    )
  }

  const queryable = access.client ?? getDatabasePool()
  const dueResult = await queryable.query<MaintenanceBillDueRow>(
    `
      select
        md.id,
        md.invoice_sequence_number::text,
        md.society_id,
        sp.code as society_code,
        sp.name as society_name,
        sp.registration_number,
        concat_ws(', ', sp.address_line_1, sp.address_line_2, sp.city, sp.state, sp.pincode) as society_address,
        sp.contact_email,
        sp.contact_phone,
        sp.settings,
        md.billing_period_id,
        bp.label as billing_period_label,
        bp.charge_type::text as billing_period_charge_type,
        md.origin::text as origin,
        bp.start_date::text as period_start_date,
        bp.end_date::text as period_end_date,
        md.due_date::text,
        md.late_fee_starts_on::text,
        md.manual_late_fee_starts_on::text,
        md.cam_payment_arrangement_id::text,
        md.flat_id,
        f.flat_number,
        b.name as block_name,
        f.unit_type,
        f.area_sq_ft::text,
        md.base_amount::text,
        md.late_fee_amount::text,
        md.waived_amount::text,
        md.paid_amount::text,
        md.total_amount::text,
        md.balance_amount::text,
        md.status::text,
        md.charge_breakdown,
        md.generated_at::text,
        billing_contact.full_name as billing_contact_name,
        billing_contact.email as billing_contact_email,
        billing_contact.mobile_number as billing_contact_mobile,
        bank.bank_name,
        bank.account_name,
        bank.account_number,
        bank.ifsc_code,
        bank.branch_name,
        bank.upi_id,
        bank_accounts.bank_accounts,
        payment_qr.storage_object_key as payment_qr_storage_object_key,
        payment_qr.mime_type as payment_qr_mime_type,
        cam_coverage.id::text as cam_advance_coverage_id,
        cam_coverage.covered_from::text as cam_advance_covered_from,
        cam_coverage.covered_until::text as cam_advance_paid_until,
        cam_coverage.amount::text as cam_advance_amount
      from maintenance_dues md
      inner join society_profile sp on sp.id = md.society_id
      inner join billing_periods bp on bp.id = md.billing_period_id
      inner join flats f on f.id = md.flat_id
      inner join blocks b on b.id = f.block_id
      left join lateral (
        select
          u.full_name,
          u.email::text,
          u.mobile_number
        from flat_residents fr
        inner join users u on u.id = fr.user_id
        where fr.flat_id = f.id
          and fr.is_active = true
          and u.is_active = true
        order by fr.is_billing_contact desc, fr.is_primary_contact desc, fr.created_at asc
        limit 1
      ) billing_contact on true
      left join lateral (
        select
          bank_name,
          account_name,
          account_number,
          ifsc_code,
          branch_name,
          upi_id
        from society_bank_accounts
        where society_id = sp.id
          and is_active = true
        order by is_default desc, created_at asc
        limit 1
      ) bank on true
      left join lateral (
        select
          coalesce(
            jsonb_agg(
              jsonb_build_object(
                'bankName', ba.bank_name,
                'accountName', ba.account_name,
                'accountNumber', ba.account_number,
                'ifscCode', ba.ifsc_code,
                'branchName', ba.branch_name,
                'upiId', ba.upi_id
              )
              order by ba.is_default desc, ba.created_at asc
            ),
            '[]'::jsonb
          ) as bank_accounts
        from society_bank_accounts ba
        where ba.society_id = sp.id
          and ba.is_active = true
      ) bank_accounts on true
      left join file_objects payment_qr
        on payment_qr.id = sp.payment_qr_file_id
        and payment_qr.storage_target_key = 'qr_images'
        and payment_qr.upload_status = 'READY'
      left join lateral (
        ${camAdvanceCoverageLateralSql('f', 'bp')}
      ) cam_coverage on bp.charge_type = 'CAM'
      where ${filters.join(' and ')}
      limit 1
    `,
    params,
  )

  const due = dueResult.rows[0]
  if (!due) {
    throw new AppError({
      code: 'NOT_FOUND',
      statusCode: 404,
      message: 'Maintenance bill not found.',
    })
  }

  const settings = normalizeSocietySettings(due.settings)
  const currentChargeBreakdown = Array.isArray(due.charge_breakdown)
    ? due.charge_breakdown as ChargeBreakdownItem[]
    : []
  const hasDgBillingComponent =
    due.billing_period_charge_type === 'DG_SET' ||
    currentChargeBreakdown.some(isDgSetCharge)
  const [currentPaymentEvents, dgFinancialContext] = await Promise.all([
    getVerifiedDuePaymentEvents(queryable, [due.id]),
    hasDgBillingComponent
      ? Promise.all([
          queryable.query<{ advance_applied_amount: string }>(
            `
              select coalesce(sum(pa.allocated_amount) filter (
                where p.mode = 'ADVANCE_CREDIT' and p.status = 'VERIFIED'
              ), 0)::text as advance_applied_amount
              from payment_allocations pa
              inner join payments p on p.id = pa.payment_id
              where pa.maintenance_due_id = $1
            `,
            [due.id],
          ),
          queryable.query<{ available_amount: string }>(
            `
              select coalesce(sum(current_balance), 0)::text as available_amount
              from resident_advance_credits
              where society_id = $1
                and flat_id = $2
                and applicable_charge_type = 'DG_SET'
                and status = 'ACTIVE'
                and current_balance > 0
            `,
            [due.society_id, due.flat_id],
          ),
        ])
      : Promise.resolve(null),
  ])
  const currentAdvanceAppliedAmount = roundBillMoney(
    Number(dgFinancialContext?.[0].rows[0]?.advance_applied_amount ?? 0),
  )
  const availableDgAdvanceAmount = roundBillMoney(
    Number(dgFinancialContext?.[1].rows[0]?.available_amount ?? 0),
  )
  const hasFullCamAdvanceCoverage =
    due.billing_period_charge_type === 'CAM' &&
    Boolean(due.cam_advance_coverage_id)
  const computedCurrentAmounts = resolveDgAwareBillingDueAmountsForDisplay(
    {
      dueDate: due.due_date,
      billingPeriodChargeType: due.billing_period_charge_type,
      billingPeriodStartDate: due.period_start_date,
      billingPeriodEndDate: due.period_end_date,
      chargeBreakdown: currentChargeBreakdown,
      lateFeeStartsOn: due.late_fee_starts_on,
      manualLateFeeStartsOn: due.manual_late_fee_starts_on,
      baseAmount: Number(due.base_amount),
      lateFeeAmount: Number(due.late_fee_amount),
      paidAmount: Number(due.paid_amount),
      waivedAmount: Number(due.waived_amount),
      totalAmount: Number(due.total_amount),
      balanceAmount: Number(due.balance_amount),
      storedStatus: due.status,
      paymentEvents: currentPaymentEvents.get(due.id) ?? [],
    },
    todayDate(),
    settings.graceDays,
    settings.lateFeePerDay,
    settings,
  )
  const currentAmounts = hasFullCamAdvanceCoverage
    ? {
        lateFeeAmount: 0,
        totalAmount: 0,
        balanceAmount: 0,
        status: 'PAID' as import('~/types/domain').DueStatus,
        installmentPlanApplied: false,
        installmentCount: 0,
        coveredInstallmentCount: 0,
        installmentAmount: 0,
        nextInstallmentDueDate: null,
        effectiveLateFeeStartsOn: null,
        penaltyFreeUntilDate: null,
        lateFeeDays: 0,
      }
    : computedCurrentAmounts
  const currentTiming = {
    effectiveLateFeeStartsOn:
      computedCurrentAmounts.effectiveLateFeeStartsOn,
    penaltyFreeUntilDate: computedCurrentAmounts.penaltyFreeUntilDate,
  }

  const previousResult = await queryable.query<PreviousDueRow>(
    `
      select
        md.id,
        md.due_date::text,
        md.late_fee_starts_on::text,
        md.manual_late_fee_starts_on::text,
        bp.charge_type::text as billing_period_charge_type,
        bp.start_date::text as billing_period_start_date,
        bp.end_date::text as billing_period_end_date,
        md.charge_breakdown,
        md.base_amount::text,
        md.waived_amount::text,
        md.paid_amount::text,
        md.status::text
      from maintenance_dues md
      inner join billing_periods bp on bp.id = md.billing_period_id
      where md.society_id = $1
        and md.flat_id = $2
        and md.id <> $3
        and bp.start_date < $4::date
        and md.status not in ('PAID', 'WAIVED', 'CANCELLED')
      order by bp.start_date asc
    `,
    [due.society_id, due.flat_id, due.id, due.period_start_date],
  )
  const previousPaymentEvents = await getVerifiedDuePaymentEvents(
    queryable,
    previousResult.rows.map((previousDue) => previousDue.id),
  )

  const previousBalances = previousResult.rows.reduce(
    (totals, previousDue) => {
      const previousChargeBreakdown = Array.isArray(previousDue.charge_breakdown)
        ? previousDue.charge_breakdown as ChargeBreakdownItem[]
        : []
      const computed = computeDgAwareBillingDueAmounts(
        {
          dueDate: previousDue.due_date,
          billingPeriodChargeType: previousDue.billing_period_charge_type,
          billingPeriodStartDate: previousDue.billing_period_start_date,
          billingPeriodEndDate: previousDue.billing_period_end_date,
          chargeBreakdown: previousChargeBreakdown,
          lateFeeStartsOn: previousDue.late_fee_starts_on,
          manualLateFeeStartsOn: previousDue.manual_late_fee_starts_on,
          baseAmount: Number(previousDue.base_amount),
          paidAmount: Number(previousDue.paid_amount),
          waivedAmount: Number(previousDue.waived_amount),
          storedStatus: previousDue.status,
          paymentEvents: previousPaymentEvents.get(previousDue.id) ?? [],
        },
        todayDate(),
        settings.graceDays,
        settings.lateFeePerDay,
        settings,
      )

      totals.all += computed.balanceAmount
      if (previousDue.billing_period_charge_type === 'DG_SET') {
        totals.dg += computed.balanceAmount
      } else {
        totals.nonDg += computed.balanceAmount
      }
      return totals
    },
    { all: 0, dg: 0, nonDg: 0 },
  )
  const previousOutstanding = roundBillMoney(previousBalances.all)
  const previousDgOutstanding = roundBillMoney(previousBalances.dg)
  const previousNonDgOutstanding = roundBillMoney(previousBalances.nonDg)

  let chargeBreakdown = normalizeBillChargeBreakdown(due.charge_breakdown, Number(due.base_amount))
  if (
    hasFullCamAdvanceCoverage &&
    due.cam_advance_covered_from &&
    due.cam_advance_paid_until &&
    sumBillCamAdvanceAdjustments(chargeBreakdown) <= 0
  ) {
    chargeBreakdown = applyCamAdvanceCoverageToChargeBreakdown(
      chargeBreakdown,
      summarizeCamAdvanceCoverage(
        due.period_start_date,
        due.period_end_date,
        [{
          coveredFrom: due.cam_advance_covered_from,
          coveredUntil: due.cam_advance_paid_until,
          amount: due.cam_advance_amount == null ? null : Number(due.cam_advance_amount),
        }],
      ),
      {
        flatAreaSqFt: due.area_sq_ft ? Number(due.area_sq_ft) : null,
        treatUnclassifiedChargesAsCam: true,
      },
    )
  }
  const hasCamCharge = chargeBreakdown.some(isCamCharge)
  const hasDgCharge = chargeBreakdown.some(isDgSetCharge)
  const maintenanceBillNumber = buildMaintenanceBillNumber(
    due,
    hasCamCharge ? 'CAM' : 'DUES',
  )
  const dgBillNumber = buildMaintenanceBillNumber(due, 'DG')
  const billNumber = hasDgCharge && !hasCamCharge
    ? dgBillNumber
    : maintenanceBillNumber
  const fileName = buildMaintenanceBillFileName(due, chargeBreakdown)
  const currentBalance = currentAmounts.balanceAmount
  const netPayable = roundBillMoney(currentBalance + previousOutstanding)

  return {
    due,
    settings,
    billNumber,
    maintenanceBillNumber,
    dgBillNumber,
    fileName,
    chargeBreakdown,
    previousOutstanding,
    previousDgOutstanding,
    previousNonDgOutstanding,
    currentAdvanceAppliedAmount,
    availableDgAdvanceAmount,
    currentAmounts,
    currentTiming,
    currentBalance,
    netPayable,
  }
}

export const generateMaintenanceBillPdf = async (
  dueId: string,
  access: MaintenanceBillAccess = {},
) => {
  const bill = await getMaintenanceBillData(dueId, access)
  const {
    due,
    settings,
    chargeBreakdown,
    currentAmounts,
    currentTiming,
    previousNonDgOutstanding: previousOutstanding,
    previousDgOutstanding,
    currentAdvanceAppliedAmount,
    availableDgAdvanceAmount,
    fileName,
  } = bill
  const flatLabel = `${due.block_name} ${due.flat_number}`
  const compactFlatNumber = getCompactFlatNumber(due)
  const dgCharges = chargeBreakdown.filter(isDgSetCharge)
  const maintenanceCharges = chargeBreakdown.filter((charge) => !isDgSetCharge(charge))
  const invoiceCharges = maintenanceCharges.length > 0 || dgCharges.length > 0
    ? maintenanceCharges
    : chargeBreakdown
  const hasSeparateDgBill = dgCharges.length > 0
  const maintenanceAmount = sumBillCharges(invoiceCharges)
  const dgAmount = sumBillCharges(dgCharges)
  const dgInterestAmount = roundBillMoney(
    dgCharges.reduce((sum, charge) => {
      const amount = Number(charge.interestAmount ?? 0)
      return sum + (Number.isFinite(amount) ? Math.max(0, amount) : 0)
    }, 0),
  )
  const invoiceStampImage = await getSocietyStampImageForPdf()
  const uploadedPaymentQrImage = await getUploadedPaymentQrImageForPdf(due)
  const societyBankAccounts = getSocietyBankAccountsForPdf(due)
  let maintenanceSectionTotal: number | null = null

  const dgOuterLayout = {
    hLineWidth: () => 0.9,
    vLineWidth: () => 0.9,
    hLineColor: () => '#111827',
    vLineColor: () => '#111827',
    paddingLeft: () => 0,
    paddingRight: () => 0,
    paddingTop: () => 0,
    paddingBottom: () => 0,
  }

  const dgDenseGridLayout = {
    hLineWidth: () => 0.55,
    vLineWidth: () => 0.55,
    hLineColor: () => '#111827',
    vLineColor: () => '#111827',
    paddingLeft: () => 2,
    paddingRight: () => 2,
    paddingTop: () => 1.6,
    paddingBottom: () => 1.6,
  }

  const buildMaintenanceInvoiceSection = async (): Promise<Record<string, unknown>[]> => {
    if (invoiceCharges.length === 0) {
      return []
    }

    const invoicePeriodLabel = formatInvoicePeriodLabel(due)
    const invoiceFlatNumber = due.block_name && !due.flat_number.toLowerCase().includes(due.block_name.toLowerCase())
      ? `${due.block_name}-${due.flat_number}`
      : due.flat_number
    const camAdvanceAdjustmentAmount = sumBillCamAdvanceAdjustments(invoiceCharges)
    const grossMaintenanceAmount = roundBillMoney(maintenanceAmount + camAdvanceAdjustmentAmount)
    const camAdvanceSummaryText = camAdvanceAdjustmentAmount > 0
      ? getBillCamAdvanceSummaryText(invoiceCharges)
      : null
    const mainParticular = invoiceCharges.some(isCamCharge)
      ? `${camAdvanceAdjustmentAmount > 0 ? 'Gross ' : ''}Maintenance Charges for the Period ${invoicePeriodLabel}`
      : `${invoiceCharges[0]?.label ?? 'Maintenance Charges'} for the Period ${invoicePeriodLabel}`
    const lateFeeAmount = hasSeparateDgBill ? 0 : roundBillMoney(currentAmounts.lateFeeAmount)
    const waivedAmount = hasSeparateDgBill ? 0 : roundBillMoney(Number(due.waived_amount))
    const paidAmount = hasSeparateDgBill ? 0 : roundBillMoney(Number(due.paid_amount))
    const invoiceLineItems = [
      { serial: '1', particulars: mainParticular, amount: grossMaintenanceAmount },
      ...(camAdvanceAdjustmentAmount > 0
        ? [{
            serial: '',
            particulars: camAdvanceSummaryText
              ? `Less: CAM advance paid (${camAdvanceSummaryText})`
              : 'Less: CAM advance paid',
            amount: -camAdvanceAdjustmentAmount,
          }]
        : []),
      ...(lateFeeAmount > 0
        ? [{ serial: '', particulars: 'Late Payment Charges', amount: lateFeeAmount }]
        : []),
      ...(waivedAmount > 0
        ? [{ serial: '', particulars: 'Waiver / Adjustment', amount: -waivedAmount }]
        : []),
      ...(paidAmount > 0
        ? [{ serial: '', particulars: 'Paid / Adjusted for this Period', amount: -paidAmount }]
        : []),
      ...(previousOutstanding > 0
        ? [{ serial: '', particulars: 'Previous Outstanding', amount: previousOutstanding }]
        : []),
    ]
    const invoiceTotal = roundBillMoney(invoiceLineItems.reduce((sum, item) => sum + item.amount, 0))
    const camQrPayload = buildUpiPaymentPayload(due, invoiceTotal, bill.maintenanceBillNumber)
    const camQrImage = uploadedPaymentQrImage ?? (camQrPayload
      ? await QRCode.toDataURL(camQrPayload, { margin: 1, width: 180 })
      : null)
    maintenanceSectionTotal = invoiceTotal
    const primaryInvoiceCharge = invoiceCharges.find(isCamCharge) ?? invoiceCharges[0]
    const areaSqFt = primaryInvoiceCharge?.areaSqFt
      ?? (Number.isFinite(Number(due.area_sq_ft)) ? Number(due.area_sq_ft) : null)
    const ratePerSqFt = primaryInvoiceCharge?.ratePerSqFt ?? null
    const societyAddressLines = (due.society_address || '')
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
    const buyerName = due.billing_contact_name?.trim() || flatLabel
    const firstBankAccount = societyBankAccounts[0] ?? null
    const paymentContact = due.contact_phone ?? due.billing_contact_mobile ?? 'society office'
    const dueDay = getOrdinalDay(due.due_date)
    const camInvoiceColumnWidths = [16, 210, 56, 56, 26, 86]
    const camInvoiceTableWidth = camInvoiceColumnWidths.reduce((sum, width) => sum + width, 0)
    const remarksLines = [
      areaSqFt && ratePerSqFt
        ? `${formatBillPlainNumber(areaSqFt)} Sq Feet@${formatBillPlainNumber(ratePerSqFt)} per sq feet`
        : areaSqFt
          ? `${formatBillPlainNumber(areaSqFt)} Sq Feet`
          : '',
      invoiceFlatNumber,
      ...(currentAmounts.installmentPlanApplied &&
      currentAmounts.nextInstallmentDueDate
        ? [
            `Quarterly CAM monthly installment checkpoint: ${formatInvoiceDate(currentAmounts.nextInstallmentDueDate)}`,
          ]
        : []),
      ...((due.late_fee_starts_on || due.manual_late_fee_starts_on) &&
      currentTiming.effectiveLateFeeStartsOn
        ? [`Approved payment arrangement: no late fee through ${formatInvoiceDate(addBillingDays(currentTiming.effectiveLateFeeStartsOn, -1))}`]
        : []),
      ...(camAdvanceAdjustmentAmount > 0
        ? [
            `CAM advance paid: ${formatInvoiceCurrency(camAdvanceAdjustmentAmount)} deducted; remaining CAM dues: ${formatInvoiceCurrency(maintenanceAmount)}`,
          ]
        : []),
    ].filter(Boolean)

    const invoiceMetaCell = (label: string, value = '', bold = false) => ({
      stack: [
        { text: label, style: 'camMetaLabel' },
        ...(value ? [{ text: value, style: bold ? 'camMetaValueBold' : 'camMetaValue' }] : []),
      ],
      margin: [3, 3, 3, 2],
      colSpan: 2,
    })

    const camInvoiceLayout = {
      hLineWidth: () => 0.55,
      vLineWidth: () => 0.55,
      hLineColor: () => '#000000',
      vLineColor: () => '#000000',
      paddingLeft: () => 0,
      paddingRight: () => 0,
      paddingTop: () => 0,
      paddingBottom: () => 0,
    }

    const camSignatureTopLineLayout = {
      hLineWidth: (lineIndex: number) => lineIndex === 0 ? 0.55 : 0,
      vLineWidth: () => 0,
      hLineColor: () => '#000000',
      vLineColor: () => '#000000',
      paddingLeft: () => 0,
      paddingRight: () => 0,
      paddingTop: () => 2,
      paddingBottom: () => 0,
    }

    return [
      {
        text: 'INVOICE',
        style: 'camInvoiceTitle',
        alignment: 'center',
        margin: [0, 4, 0, 8],
      },
      {
        columns: [
          { width: '*', text: '' },
          {
            width: camInvoiceTableWidth,
            table: {
              widths: camInvoiceColumnWidths,
              heights: (rowIndex: number) => {
                if (rowIndex === 0) return 50
                if (rowIndex >= 1 && rowIndex <= 5) return 22
                if (rowIndex === 6) return 24
                if (rowIndex === 7) return 206
                if (rowIndex === 8) return 20
                if (rowIndex === 9) return 40
                if (rowIndex === 10) return camQrImage ? 184 : 96
                return 20
              },
              body: [
            [
              {
                stack: [
                  { text: due.society_name, style: 'camSocietyName' },
                  ...societyAddressLines.map((line) => ({ text: line, style: 'camSocietyLine' })),
                  { text: `Contact : ${due.contact_phone ?? '-'}`, style: 'camSocietyLine' },
                ],
                margin: [4, 6, 4, 4],
                colSpan: 2,
              },
              {},
              invoiceMetaCell('Invoice No.', bill.maintenanceBillNumber, true),
              {},
              invoiceMetaCell('Dated', formatInvoiceDate(due.generated_at), true),
              {},
            ],
            [
              {
                stack: [
                  { text: 'Buyer (Bill to)', style: 'camBuyerLabel' },
                  { text: buyerName, style: 'camBuyerName', margin: [0, 12, 0, 0] },
                ],
                margin: [4, 5, 4, 4],
                colSpan: 2,
                rowSpan: 5,
              },
              {},
              invoiceMetaCell('Delivery Note'),
              {},
              invoiceMetaCell('Due Date', formatInvoiceDate(due.due_date), true),
              {},
            ],
            [
              {},
              {},
              invoiceMetaCell('Reference No. & Date.'),
              {},
              invoiceMetaCell('Other References'),
              {},
            ],
            [
              {},
              {},
              invoiceMetaCell("Buyer's Order No."),
              {},
              invoiceMetaCell('Dated'),
              {},
            ],
            [
              {},
              {},
              invoiceMetaCell('Dispatch Doc No.'),
              {},
              invoiceMetaCell('Delivery Note Date'),
              {},
            ],
            [
              {},
              {},
              invoiceMetaCell('Dispatched through'),
              {},
              invoiceMetaCell('Destination'),
              {},
            ],
            [
              { text: ['Sl\n', { text: 'No.', fontSize: 5 }], style: 'camTableHeader', alignment: 'center' },
              { text: 'Particulars', style: 'camTableHeader', alignment: 'center' },
              { text: 'Quantity', style: 'camTableHeader', alignment: 'center' },
              { text: 'Rate', style: 'camTableHeader', alignment: 'center' },
              { text: 'per', style: 'camTableHeader', alignment: 'center' },
              { text: 'Amount', style: 'camTableHeader', alignment: 'center' },
            ],
            [
              {
                stack: invoiceLineItems.map((item, index) => ({
                  text: item.serial,
                  style: 'camItemCell',
                  alignment: 'center',
                  margin: [0, index === 0 ? 9 : 4, 0, 0],
                })),
              },
              {
                stack: invoiceLineItems.map((item, index) => ({
                  text: item.particulars,
                  style: 'camParticularCell',
                  alignment: 'center',
                  margin: [0, index === 0 ? 9 : 4, 0, 0],
                })),
              },
              { text: '', style: 'camItemCell' },
              { text: '', style: 'camItemCell' },
              { text: '', style: 'camItemCell' },
              {
                stack: invoiceLineItems.map((item, index) => ({
                  text: formatInvoiceAmount(item.amount),
                  style: 'camParticularCell',
                  alignment: 'right',
                  margin: [0, index === 0 ? 9 : 4, 8, 0],
                })),
              },
            ],
            [
              { text: '', style: 'camItemCell' },
              { text: 'Total', style: 'camTotalLabel', alignment: 'right', margin: [0, 4, 4, 0] },
              { text: '', style: 'camItemCell' },
              { text: '', style: 'camItemCell' },
              { text: '', style: 'camItemCell' },
              { text: formatInvoiceCurrency(invoiceTotal), style: 'camGrandTotal', alignment: 'right', margin: [0, 3, 6, 0] },
            ],
            [
              {
                stack: [
                  { text: 'Amount Chargeable (in words)', style: 'camTinyText' },
                  {
                    columns: [
                      { text: formatInrAmountInWords(invoiceTotal), style: 'camAmountWords', width: '*' },
                      { text: 'E. & O.E', style: 'camEoe', width: 58, alignment: 'right' },
                    ],
                  },
                ],
                margin: [4, 4, 6, 3],
                colSpan: 6,
              },
              {},
              {},
              {},
              {},
              {},
            ],
            [
              {
                stack: [
                  { text: 'Remarks:', style: 'camRemarksTitle' },
                  { text: remarksLines.join('\n') || invoiceFlatNumber, style: 'camFooterText', margin: [0, 2, 0, 8] },
                  { text: 'Declaration', style: 'camDeclaration' },
                  {
                    text: [
                      'Terms and Conditions:\n',
                      `1) Maintenance is due by the ${dueDay} of each month.\n`,
                      '2) Late payments will incur penalties.\n',
                      '3) Non-payment may result in service suspension.\n\n',
                      `4) Raise billing disputes before the ${dueDay}.\n`,
                      `5) Kindly share the payment screenshot on ${paymentContact} once payment is done.`,
                    ],
                    style: 'camFooterText',
                  },
                ],
                margin: [4, 5, 4, 3],
                colSpan: 2,
              },
              {},
              {
                stack: [
                  { text: "Company's Bank Details", style: 'camFooterTitle' },
                  {
                    table: {
                      widths: [72, '*'],
                      body: [
                        [
                          { text: 'Bank Name', style: 'camFooterText' },
                          { text: `: ${firstBankAccount?.bankName ?? '-'}`, style: 'camFooterBold' },
                        ],
                        [
                          { text: 'A/c No.', style: 'camFooterText' },
                          { text: `: ${firstBankAccount?.accountNumber ?? '-'}`, style: 'camFooterBold' },
                        ],
                        [
                          { text: 'Branch & IFS Code', style: 'camFooterText' },
                          { text: `: ${firstBankAccount?.ifscCode ?? '-'}`, style: 'camFooterBold' },
                        ],
                      ],
                    },
                    layout: 'noBorders',
                    margin: [0, 2, 0, 2],
                  },
                  {
                    table: {
                      widths: ['*'],
                      heights: [66],
                      body: [
                        [
                          {
                            stack: [
                              { text: `for ${due.society_name}`, style: 'camFooterBold', alignment: 'center' },
                              ...(invoiceStampImage
                                ? [
                                    {
                                      image: invoiceStampImage,
                                      fit: [132, 46],
                                      alignment: 'center',
                                      margin: [0, 1, 0, 1],
                                    },
                                  ]
                                : [{ text: '', margin: [0, 24, 0, 12] }]),
                              { text: 'Authorised Signatory', style: 'camFooterText', alignment: 'right', margin: [0, 0, 5, 0] },
                            ],
                          },
                        ],
                      ],
                    },
                    layout: camSignatureTopLineLayout,
                  },
                  ...(camQrImage
                    ? [{
                        stack: [
                          { image: camQrImage, fit: [72, 72], alignment: 'center' },
                          { text: 'Scan to pay', style: 'camTinyText', alignment: 'center' },
                        ],
                        margin: [0, 3, 0, 0],
                      }]
                    : []),
                ],
                margin: [4, 5, 0, 0],
                colSpan: 4,
              },
              {},
              {},
              {},
            ],
              ],
            },
            layout: camInvoiceLayout,
          },
          { width: '*', text: '' },
        ],
        columnGap: 0,
      },
      {
        text: 'This is a Computer Generated Invoice',
        style: 'camComputerGenerated',
        alignment: 'center',
        margin: [0, 10, 0, 0],
      },
    ]
  }

  const buildDgBillNoticeSection = async (): Promise<Record<string, unknown>[]> => {
    if (dgCharges.length === 0) {
      return []
    }

    const primaryCharge = dgCharges[0]!
    const openingReading = primaryCharge.openingReading ?? null
    const closingReading = primaryCharge.closingReading ?? null
    const consumedUnits = primaryCharge.consumedUnits
      ?? (openingReading != null && closingReading != null
        ? Math.max(0, getMeterConsumption(openingReading, closingReading))
        : null)
    const ratePerUnit = primaryCharge.ratePerUnit
      ?? (consumedUnits && consumedUnits > 0 ? roundBillMoney(dgAmount / consumedUnits) : null)
    const isStandaloneDgBill = maintenanceSectionTotal == null
    const pdfAmountAllocation = resolveBillPdfAmountAllocation({
      hasDgSection: true,
      maintenanceSectionTotal,
      mixedDgComponentAmount: roundBillMoney(dgAmount + dgInterestAmount),
      currentDueBalanceAmount: currentAmounts.balanceAmount,
      previousOutstandingAmount: previousDgOutstanding,
    })
    const legacyDgReferenceAmount = dgCharges.reduce(
      (sum, charge) => sum + Number(charge.previousOutstanding ?? 0),
      0,
    )
    const dgAmounts = resolveDgBillAmountSummary({
      currentChargeAmount: dgAmount,
      previousOutstandingAmount: previousDgOutstanding,
      previousReferenceAmount: resolveDgBillPreviousReferenceAmount({
        previousOutstandingAmount: previousDgOutstanding,
        legacyReferenceAmount: legacyDgReferenceAmount,
      }),
      interestAmount: dgInterestAmount,
      lateFeeAmount: isStandaloneDgBill ? currentAmounts.lateFeeAmount : 0,
      paidAmount: isStandaloneDgBill ? Number(due.paid_amount) : 0,
      advanceAppliedAmount: isStandaloneDgBill
        ? currentAdvanceAppliedAmount
        : 0,
      availableAdvanceAmount: availableDgAdvanceAmount,
      waivedAmount: isStandaloneDgBill ? Number(due.waived_amount) : 0,
      balanceAmount: pdfAmountAllocation.dgSectionBalanceAmount ?? 0,
    })
    const previousDgReferenceAmount = dgAmounts.previousReferenceAmount
    const previousDgOutstandingAmount = dgAmounts.previousOutstandingAmount
    const dgNetPayable = dgAmounts.netPayable
    const tariffRateLabel = primaryCharge.tariffRateLabel
      ?? (ratePerUnit != null ? `Rs.${ratePerUnit}/Unit` : '-')
    const qrPayload = buildUpiPaymentPayload(due, dgNetPayable, bill.dgBillNumber)
    const qrImage = uploadedPaymentQrImage ?? (qrPayload
      ? await QRCode.toDataURL(qrPayload, { margin: 1, width: 180 })
      : null)

    const optionalNumber = (value: number | null | undefined) =>
      value == null ? '-' : value.toLocaleString('en-IN', { maximumFractionDigits: 12 })

    const bankDetails = societyBankAccounts.length > 0
      ? societyBankAccounts
        .map((account, index) => [
          societyBankAccounts.length > 1
            ? `Society Bank Details ${index + 1}`
            : 'Society Bank Details',
          `${account.bankName} A/C NO -- ${account.accountNumber}`,
          `Branch Address -- ${account.branchName ?? '-'}`,
          `IFSC CODE: -- ${account.ifscCode}`,
          account.upiId ? `UPI ID: -- ${account.upiId}` : '',
        ].filter(Boolean).join('\n'))
        .join('\n\n')
      : `Bank Name: -- ${due.society_name}\nA/C No: -- -\nIFSC CODE: -- -`

    const addressParts = (due.society_address || '')
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
    const headerAddressLine = addressParts.length > 2
      ? addressParts.slice(0, -2).join(', ')
      : (due.society_address || '-')
    const headerCityLine = addressParts.length > 2
      ? addressParts.slice(-2).join(', ')
      : ''
    const dgPeriodText = `${formatDgBillDate(due.period_start_date)} to ${formatDgBillDate(due.period_end_date)}`
    const paymentContact = due.contact_phone ?? due.billing_contact_mobile ?? 'society office'

    return [
      {
        table: {
          widths: ['*'],
          body: [
            [
              {
                stack: [
                  {
                    table: {
                      widths: ['*'],
                      heights: [14, 14, 14, 13, 13, 13, 16],
                      body: [
                        [{ text: due.society_name.toUpperCase(), style: 'dgBrand', alignment: 'center', fillColor: '#bfbfbf' }],
                        [{ text: headerAddressLine, style: 'dgBrandSub', alignment: 'center', fillColor: '#bfbfbf' }],
                        [{ text: headerCityLine, style: 'dgBrandSub', alignment: 'center', fillColor: '#bfbfbf' }],
                        [{ text: '', style: 'dgHeaderBlank', fillColor: '#bfbfbf' }],
                        [{ text: '', style: 'dgHeaderBlank', fillColor: '#bfbfbf' }],
                        [{ text: '', style: 'dgHeaderBlank', fillColor: '#bfbfbf' }],
                        [{ text: 'BILL CUM NOTICE', style: 'dgNoticeTitle', alignment: 'center', fillColor: '#d9d9d9' }],
                      ],
                    },
                    layout: dgDenseGridLayout,
                  },
                  {
                    table: {
                      widths: ['14%', '36%', '18%', '32%'],
                      body: [
                        [
                          { text: 'Flat No.:', style: 'dgLabel' },
                          { text: compactFlatNumber, style: 'dgValueBold' },
                          { text: 'Invoice No.:', style: 'dgLabel' },
                          { text: bill.dgBillNumber, style: 'dgValueBold' },
                        ],
                        [
                          { text: 'Address:', style: 'dgLabel' },
                          { text: due.society_address || '-', style: 'dgValue' },
                          { text: 'LAST DATE TO PAY :', style: 'dgLabel' },
                          { text: formatDgBillDate(due.due_date), style: 'dgValueBold' },
                        ],
                        [
                          { text: 'PHONE:', style: 'dgLabel' },
                          { text: due.billing_contact_mobile ?? due.contact_phone ?? '-', style: 'dgValue' },
                          { text: 'Dated -', style: 'dgLabel' },
                          { text: formatDgBillDate(due.generated_at), style: 'dgValue' },
                        ],
                        [
                          { text: 'EMAIL ID:', style: 'dgLabel' },
                          { text: due.billing_contact_email ?? due.contact_email ?? '-', style: 'dgValue' },
                          { text: 'PERIOD:', style: 'dgLabel' },
                          { text: dgPeriodText, style: 'dgValueBold' },
                        ],
                        [
                          { text: '', style: 'dgLabel' },
                          { text: '', style: 'dgValue' },
                          { text: 'CONNECTION LOAD:', style: 'dgLabel' },
                          { text: primaryCharge.connectionLoad ?? '4 KW (5KVA)', style: 'dgValueBold' },
                        ],
                      ],
                    },
                    layout: dgDenseGridLayout,
                  },
                  {
                    table: {
                      widths: ['70%', '14%', '16%'],
                      body: [
                        [
                          { text: `STATE: ${primaryCharge.state ?? 'PUNJAB'}`, style: 'dgLabel' },
                          { text: 'STATE CODE:', style: 'dgLabel' },
                          { text: primaryCharge.stateCode ?? '03', style: 'dgValueBold' },
                        ],
                      ],
                    },
                    layout: dgDenseGridLayout,
                  },
                  {
                    table: {
                      widths: ['18%', '14%', '16%', '16%', '14%', '22%'],
                      body: [
                        [
                          { text: 'ELECTRICITY TYPE', style: 'dgTableHeader' },
                          { text: 'MTR NO.', style: 'dgTableHeader' },
                          { text: 'OPENING', style: 'dgTableHeaderRight' },
                          { text: 'CLOSING', style: 'dgTableHeaderRight' },
                          { text: 'CON', style: 'dgTableHeaderRight' },
                          { text: 'TARIFF RATE PER UNIT', style: 'dgTableHeaderRight' },
                        ],
                        [
                          { text: primaryCharge.electricityType ?? 'POWER BACK UP', style: 'dgValueBold' },
                          { text: primaryCharge.meterNo ?? '-', style: 'dgValue' },
                          { text: optionalNumber(openingReading), style: 'dgValueRight' },
                          { text: optionalNumber(closingReading), style: 'dgValueRight' },
                          { text: optionalNumber(consumedUnits), style: 'dgValueRight' },
                          { text: tariffRateLabel, style: 'dgValueRight' },
                        ],
                      ],
                    },
                    layout: dgDenseGridLayout,
                  },
                  {
                    table: {
                      widths: ['*', '16%', '18%', '18%'],
                      body: [
                        [
                          { text: 'DESCRIPTION', style: 'dgTableHeader' },
                          { text: 'UNITS(KWH)', style: 'dgTableHeaderRight' },
                          { text: 'RATE', style: 'dgTableHeaderRight' },
                          { text: 'AMOUNT (Rs.)', style: 'dgTableHeaderRight' },
                        ],
                        [
                          { text: getDgBillCurrentChargeLabel(due.origin), style: 'dgValueBold' },
                          { text: optionalNumber(consumedUnits), style: 'dgValueRight' },
                          { text: tariffRateLabel, style: 'dgValueRight' },
                          { text: formatBillPlainNumber(dgAmounts.currentChargeAmount), style: 'dgValueRight' },
                        ],
                        ...(previousDgOutstandingAmount > 0
                          ? [[
                              { text: 'PREVIOUS DG OUTSTANDING', style: 'dgValueBold' },
                              { text: '', style: 'dgValueRight' },
                              { text: '', style: 'dgValueRight' },
                              { text: formatBillPlainNumber(previousDgOutstandingAmount), style: 'dgValueRight' },
                            ]]
                          : []),
                        ...(previousDgReferenceAmount > 0
                          ? [[
                              { text: 'LEGACY DG REFERENCE (NON-PAYABLE)', style: 'dgValueBold' },
                              { text: '', style: 'dgValueRight' },
                              { text: '', style: 'dgValueRight' },
                              { text: formatBillPlainNumber(previousDgReferenceAmount), style: 'dgValueRight' },
                            ]]
                          : []),
                        ...(dgAmounts.lateFeeAmount > 0
                          ? [[
                              { text: 'LATE PAYMENT CHARGES', style: 'dgValueBold' },
                              { text: '', style: 'dgValueRight' },
                              { text: '', style: 'dgValueRight' },
                              { text: formatBillPlainNumber(dgAmounts.lateFeeAmount), style: 'dgValueRight' },
                            ]]
                          : []),
                        [
                          { text: 'GROSS AMOUNT BEFORE ADJUSTMENTS', style: 'dgValueBold' },
                          { text: '', style: 'dgValueRight' },
                          { text: '', style: 'dgValueRight' },
                          { text: formatBillPlainNumber(dgAmounts.grossAmount), style: 'dgValueRight' },
                        ],
                        ...(dgAmounts.cashPaidAmount > 0
                          ? [[
                              { text: 'LESS: CASH / ONLINE PAYMENTS', style: 'dgValueBold' },
                              { text: '', style: 'dgValueRight' },
                              { text: '', style: 'dgValueRight' },
                              { text: `-${formatBillPlainNumber(dgAmounts.cashPaidAmount)}`, style: 'dgValueRight' },
                            ]]
                          : []),
                        ...(dgAmounts.advanceAppliedAmount > 0
                          ? [[
                              { text: 'LESS: DG ADVANCE APPLIED', style: 'dgValueBold' },
                              { text: '', style: 'dgValueRight' },
                              { text: '', style: 'dgValueRight' },
                              { text: `-${formatBillPlainNumber(dgAmounts.advanceAppliedAmount)}`, style: 'dgValueRight' },
                            ]]
                          : []),
                        ...(dgAmounts.waivedAmount > 0
                          ? [[
                              { text: 'LESS: WAIVER / ADJUSTMENT', style: 'dgValueBold' },
                              { text: '', style: 'dgValueRight' },
                              { text: '', style: 'dgValueRight' },
                              { text: `-${formatBillPlainNumber(dgAmounts.waivedAmount)}`, style: 'dgValueRight' },
                            ]]
                          : []),
                        [
                          { text: 'NET AMOUNT PAYABLE', style: 'dgTotalLabel', colSpan: 3 },
                          {},
                          {},
                          { text: formatBillPlainNumber(dgNetPayable), style: 'dgTotalValue' },
                        ],
                        ...(dgAmounts.availableAdvanceAmount > 0
                          ? [[
                              { text: 'DG ADVANCE AVAILABLE FOR FUTURE BILLS (NOT DEDUCTED AGAIN)', style: 'dgValueBold', colSpan: 3 },
                              {},
                              {},
                              { text: formatBillPlainNumber(dgAmounts.availableAdvanceAmount), style: 'dgValueRight' },
                            ]]
                          : []),
                      ],
                    },
                    layout: dgDenseGridLayout,
                  },
                  {
                    stack: [
                      {
                        text: [
                          { text: 'TERMS & CONDITION: -\n', bold: true, italics: true },
                          `If the user fails to pay the bill on or before the due date, this bill will be treated as notice. Without prejudice to ${due.society_name}'s right to recover the billed amount, maintenance services may be disconnected ten days after the due date without further notice. Services will resume only after the billed amount${settings.dgLateFeeEnabled ? ' together with the applicable configured late fee' : ''} is paid.\n\n`,
                          'A charge of Rs. 1000/- shall be levied in case of every dishonoured Cheque.\n',
          `Payment will be accepted by Account payee Cheque/Draft only in favour of "${(societyBankAccounts[0] ?? null)?.accountName ?? due.society_name}"\n`,
                          'Payment can be made by Cash/IMPS/NEFT/RTGS/QR Scanner at the following: -',
                        ],
                        style: 'dgTerms',
                      },
                      {
                        columns: [
                          {
                            width: '*',
                            text: bankDetails,
                            style: 'dgBankDetails',
                          },
                          qrImage
                            ? {
                                width: 92,
                                image: qrImage,
                                fit: [88, 88],
                                alignment: 'center',
                              }
                            : {
                                width: 92,
                                table: {
                                  widths: ['*'],
                                  heights: [82],
                                  body: [[{ text: 'QR', style: 'dgQrFallback', alignment: 'center' }]],
                                },
                                layout: dgDenseGridLayout,
                              },
                        ],
                        columnGap: 12,
                        margin: [10, 2, 36, 0],
                      },
                      {
                        text: `*In case of NEFT/RTGS or direct deposit by Cheque etc., please send payment information on ${paymentContact}, to update your payment information in record.`,
                        style: 'dgSmallNote',
                        margin: [0, 3, 0, 5],
                      },
                      {
                        columns: [
                          {
                            width: 88,
                            stack: invoiceStampImage
                              ? [
                                  {
                                    image: invoiceStampImage,
                                    fit: [84, 66],
                                  },
                                ]
                              : [
                                  {
                                    canvas: [
                                      {
                                        type: 'ellipse',
                                        x: 27,
                                        y: 18,
                                        r1: 23,
                                        r2: 16,
                                        lineColor: '#2563eb',
                                        lineWidth: 1,
                                      },
                                    ],
                                  },
                                ],
                          },
                          {
                            width: '*',
                            text: [
                              `${due.society_name.toUpperCase()}\n\n`,
                              'AUTHORISED SIGNATORY\n',
                              '(This is Computer Generated Invoice hence does not Require Signature)',
                            ],
                            style: 'dgSignature',
                          },
                        ],
                        columnGap: 4,
                      },
                    ],
                    margin: [4, 6, 4, 4],
                  },
                ],
              },
            ],
          ],
        },
        layout: dgOuterLayout,
      },
    ]
  }

  const content: Record<string, unknown>[] = [
    ...await buildMaintenanceInvoiceSection(),
  ]
  const dgSection = await buildDgBillNoticeSection()

  if (dgSection.length > 0) {
    if (content.length > 0 && dgSection[0]) {
      dgSection[0].pageBreak = 'before'
    }
    content.push(...dgSection)
  }

  const docDefinition = {
    pageSize: 'A4',
    pageMargins: [16, 10, 16, 10],
    content,
    styles: {
      brand: { fontSize: 13, color: '#111827', bold: true },
      noticeTitle: { fontSize: 10, color: '#111827', bold: true, fillColor: '#e5e7eb' },
      subtle: { fontSize: 8, color: '#4b5563' },
      labelCell: { bold: true, fontSize: 8, color: '#111827', margin: [2, 3, 2, 3] },
      valueCell: { fontSize: 8, color: '#111827', margin: [2, 3, 2, 3] },
      valueCellBold: { fontSize: 8, color: '#111827', bold: true, margin: [2, 3, 2, 3] },
      tableHeader: { bold: true, fontSize: 8, color: '#ffffff', fillColor: '#374151', margin: [2, 3, 2, 3] },
      tableHeaderRight: { bold: true, fontSize: 8, color: '#ffffff', fillColor: '#374151', alignment: 'right', margin: [2, 3, 2, 3] },
      tableCell: { fontSize: 8, color: '#111827', margin: [2, 4, 2, 4] },
      tableCellRight: { fontSize: 8, color: '#111827', alignment: 'right', margin: [2, 4, 2, 4] },
      summaryLabel: { fontSize: 8, color: '#111827', margin: [2, 3, 2, 3] },
      summaryValue: { fontSize: 8, color: '#111827', alignment: 'right', margin: [2, 3, 2, 3] },
      summaryTotalLabel: { fontSize: 9, color: '#111827', bold: true, fillColor: '#f3f4f6', margin: [2, 4, 2, 4] },
      summaryTotalValue: { fontSize: 9, color: '#111827', bold: true, alignment: 'right', fillColor: '#f3f4f6', margin: [2, 4, 2, 4] },
      terms: { fontSize: 8, color: '#111827', italics: true, margin: [0, 4, 0, 0] },
      signature: { fontSize: 8, color: '#111827', bold: true },
      footerNote: { fontSize: 7, color: '#4b5563', italics: true },
      camInvoiceTitle: { fontSize: 13, color: '#000000', bold: true },
      camSocietyName: { fontSize: 8.8, color: '#000000', bold: true },
      camSocietyLine: { fontSize: 8.5, color: '#000000', lineHeight: 1.08 },
      camMetaLabel: { fontSize: 7.6, color: '#000000' },
      camMetaValue: { fontSize: 8.4, color: '#000000' },
      camMetaValueBold: { fontSize: 8.4, color: '#000000', bold: true },
      camBuyerLabel: { fontSize: 7.8, color: '#000000' },
      camBuyerName: { fontSize: 8.5, color: '#000000', bold: true },
      camTableHeader: { fontSize: 8.4, color: '#000000' },
      camItemCell: { fontSize: 8.4, color: '#000000' },
      camParticularCell: { fontSize: 8.4, color: '#000000', bold: true },
      camTotalLabel: { fontSize: 8.4, color: '#000000' },
      camGrandTotal: { fontSize: 12, color: '#000000', bold: true },
      camTinyText: { fontSize: 6.8, color: '#000000' },
      camAmountWords: { fontSize: 7.8, color: '#000000', bold: true, lineHeight: 1.12 },
      camEoe: { fontSize: 7.8, color: '#000000', italics: true },
      camRemarksTitle: { fontSize: 7.5, color: '#000000', italics: true },
      camDeclaration: { fontSize: 7.5, color: '#000000', decoration: 'underline' },
      camFooterTitle: { fontSize: 8, color: '#000000' },
      camFooterText: { fontSize: 7.5, color: '#000000', lineHeight: 1.05 },
      camFooterBold: { fontSize: 7.5, color: '#000000', bold: true, lineHeight: 1.05 },
      camComputerGenerated: { fontSize: 8.2, color: '#000000' },
      dgBrand: { fontSize: 11, color: '#111827', bold: true, margin: [2, 1.5, 2, 1] },
      dgBrandSub: { fontSize: 8.2, color: '#111827', bold: true, margin: [2, 1, 2, 1] },
      dgHeaderBlank: { fontSize: 4, color: '#111827', margin: [0, 0, 0, 0] },
      dgNoticeTitle: { fontSize: 8.5, color: '#111827', bold: true, margin: [2, 2, 2, 2] },
      dgLabel: { bold: true, fontSize: 6.3, color: '#111827', margin: [1, 1.4, 1, 1.4] },
      dgValue: { fontSize: 6.3, color: '#111827', margin: [1, 1.4, 1, 1.4] },
      dgValueBold: { fontSize: 6.3, color: '#111827', bold: true, margin: [1, 1.4, 1, 1.4] },
      dgValueRight: { fontSize: 6.3, color: '#111827', alignment: 'right', margin: [1, 1.4, 1, 1.4] },
      dgTableHeader: { bold: true, fontSize: 6, color: '#111827', fillColor: '#efefef', margin: [1, 1.4, 1, 1.4] },
      dgTableHeaderRight: { bold: true, fontSize: 6, color: '#111827', fillColor: '#efefef', alignment: 'right', margin: [1, 1.4, 1, 1.4] },
      dgTotalLabel: { bold: true, fontSize: 7, color: '#111827', fillColor: '#f7f7f7', margin: [1, 2, 1, 2] },
      dgTotalValue: { bold: true, fontSize: 8.5, color: '#111827', fillColor: '#f7f7f7', alignment: 'right', margin: [1, 2, 1, 2] },
      dgTerms: { fontSize: 6.2, color: '#111827', italics: true, lineHeight: 1.04 },
      dgBankDetails: { fontSize: 6.4, color: '#111827', bold: true, lineHeight: 1.2, margin: [0, 0, 0, 0] },
      dgQrFallback: { fontSize: 7, color: '#4b5563', margin: [2, 32, 2, 32] },
      dgSmallNote: { fontSize: 6.1, color: '#111827', italics: true },
      dgSignature: { fontSize: 6.4, color: '#111827', bold: true },
    },
    defaultStyle: { font: 'Roboto' },
  }

  const buffer = await createPdfBuffer(docDefinition)
  const pdfAmountAllocation = resolveBillPdfAmountAllocation({
    hasDgSection: dgCharges.length > 0,
    maintenanceSectionTotal,
    mixedDgComponentAmount: roundBillMoney(dgAmount + dgInterestAmount),
    currentDueBalanceAmount: currentAmounts.balanceAmount,
    previousOutstandingAmount: dgCharges.length > 0
      ? previousDgOutstanding
      : previousOutstanding,
  })

  return {
    buffer,
    billNumber: bill.billNumber,
    fileName: `${fileName}.pdf`,
    totalPayable: pdfAmountAllocation.totalPayable,
    dueId: due.id,
    flatLabel,
    billingPeriodLabel: due.billing_period_label,
  }
}
