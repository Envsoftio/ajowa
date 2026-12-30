import { expensePeriodSchema } from '~/shared/expense-import'
import { requirePermission } from '~/server/utils/auth'
import { createApiSuccess, validateInput } from '~/server/utils/api'
import { getExpenseTemplate } from '~/server/utils/expense-import'
import { getDatabasePool } from '~/server/utils/database'
import { getValidatedRuntimeConfig } from '~/server/utils/env'
import { toApiError } from '~/server/utils/errors'
import { setEventHeader } from '~/server/utils/http-event'
import { getQuerySafe } from '~/server/utils/master-data'

export default defineEventHandler(async (event) => {
  const { user } = await requirePermission(event, 'finance.manage')
  const input = validateInput(expensePeriodSchema, getQuerySafe(event))
  const { betterAuthSecret } = getValidatedRuntimeConfig()
  setEventHeader(event, 'cache-control', 'private, no-store')
  const client = await getDatabasePool().connect()
  try {
    const result = await getExpenseTemplate(
      client,
      { societyId: user.societyId, userId: user.id, secret: betterAuthSecret },
      input,
    )
    return createApiSuccess(event, result)
  } catch (error) {
    throw toApiError(error)
  } finally {
    client.release()
  }
})
