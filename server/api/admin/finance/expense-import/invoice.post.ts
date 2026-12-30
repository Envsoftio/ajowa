import { requirePermission } from '~/server/utils/auth'
import { createApiSuccess } from '~/server/utils/api'
import { receiveExpenseInvoice } from '~/server/utils/expense-invoices'
import { readMultipartFormParts } from '~/server/utils/multipart'
import { toApiError } from '~/server/utils/errors'

export default defineEventHandler(async (event) => {
  const { user } = await requirePermission(event, 'finance.manage')
  try {
    const parts = await readMultipartFormParts(event)
    return createApiSuccess(event, await receiveExpenseInvoice(user, parts))
  } catch (error) {
    throw toApiError(error)
  }
})
