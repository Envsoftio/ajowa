import { z } from 'zod'

export const camImportLimit = 2000
export const camMethods = [
  'CASH',
  'UPI',
  'NEFT',
  'IMPS',
  'RTGS',
  'BANK_TRANSFER',
  'CHEQUE',
] as const

export type CamPeriod = {
  id: string
  label: string
  start: string
  end: string
  count: number
}
export type CamTemplateRow = {
  dueId: string
  invoice: string
  flat: string
  resident: string
  balance: number
  signature: string
}
export type CamTemplate = {
  period: CamPeriod
  asOf: string
  bills: CamTemplateRow[]
}

const field = z.string().max(1024)
export const camImportSchema = z
  .object({
    periodId: z.string().uuid(),
    accountId: z.string().uuid(),
    asOf: z.string().date(),
    rows: z
      .array(
        z
          .object({
            row: z
              .number()
              .int()
              .min(5)
              .max(camImportLimit + 4),
            dueId: field,
            invoice: field,
            flat: field,
            resident: field,
            signature: field,
            balance: field,
            amount: field,
            date: field,
            method: field,
            reference: field,
            bank: field,
            chequeDate: field,
            notes: field,
          })
          .strict(),
      )
      .min(1)
      .max(camImportLimit),
    confirmation: z.string().length(64).optional(),
  })
  .strict()
export type CamImport = z.infer<typeof camImportSchema>
export type CamEntry = CamImport['rows'][number]
export type CamReview = {
  rows: Array<
    CamEntry & {
      errors: string[]
      before: number | null
      after: number | null
      lateFee: number | null
    }
  >
  total: number
  token: string | null
  receipts: Array<{ id: string; number: string; row: number }>
  batchId: string | null
}
