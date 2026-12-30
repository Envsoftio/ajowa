import { z } from 'zod'

export const expenseLimit = 500
const periodDate = z
  .string()
  .date()
  .regex(/^[1-9]/)
export const expensePeriodSchema = z
  .object({ start: periodDate, end: periodDate })
  .strict()
  .refine((p) => p.start <= p.end, 'Choose a valid date range.')
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const cell = z
  .string()
  .trim()
  .max(2000)
  .refine((value) => !value.includes('\0'))
export const expenseImportSchema = z
  .object({
    period: expensePeriodSchema,
    signature: digest,
    rows: z
      .array(
        z
          .object({
            row: z
              .number()
              .int()
              .min(5)
              .max(expenseLimit + 4),
            date: cell,
            title: cell,
            vendor: cell,
            invoice: cell,
            category: cell,
            account: cell,
            amount: cell,
            mode: cell,
            reference: cell,
            file: cell,
            notes: cell,
            checksum: digest.optional(),
          })
          .strict(),
      )
      .min(1)
      .max(expenseLimit),
    confirmation: digest.optional(),
    files: z.array(z.string().uuid()).max(expenseLimit).optional(),
  })
  .strict()

export type ExpensePeriod = z.infer<typeof expensePeriodSchema>
export type ExpenseImport = z.infer<typeof expenseImportSchema>
export type ExpenseRow = ExpenseImport['rows'][number]
export type ExpenseTemplate = {
  period: ExpensePeriod
  categories: { label: string; required: boolean }[]
  accounts: string[]
  modes: readonly string[]
  signature: string
}
export type ExpenseReview = {
  rows: (ExpenseRow & {
    errors: string[]
    highValue: boolean
    invoiceRequired: boolean
    transactionId?: string
  })[]
  total: number
  token: string | null
  batchId: string | null
}
