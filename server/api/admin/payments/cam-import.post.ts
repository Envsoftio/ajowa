import { camImportSchema } from '~/shared/cam-payment-import'
import { requirePermission } from '~/server/utils/auth'
import {
  createApiSuccess,
  readJsonBody,
  validateInput,
} from '~/server/utils/api'
import { runCamImport } from '~/server/utils/cam-payment-import'
import { getDatabasePool } from '~/server/utils/database'
import { getValidatedRuntimeConfig } from '~/server/utils/env'
import { toApiError } from '~/server/utils/errors'
import { setEventHeader } from '~/server/utils/http-event'

export default defineEventHandler(async (event) => {
  const { user } = await requirePermission(event, 'billing.manage')
  const input = validateInput(camImportSchema, await readJsonBody(event))
  const { betterAuthSecret, societyCode } = getValidatedRuntimeConfig()
  setEventHeader(event, 'cache-control', 'private, no-store')
  const client = await getDatabasePool().connect()
  try {
    const result = await runCamImport(
      client,
      {
        societyId: user.societyId,
        userId: user.id,
        secret: betterAuthSecret,
        societyCode,
      },
      input,
    )
    return createApiSuccess(event, result)
  } catch (error) {
    throw toApiError(error)
  } finally {
    client.release()
  }
})
