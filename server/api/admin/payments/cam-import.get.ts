import { z } from 'zod'
import { requirePermission } from '~/server/utils/auth'
import { createApiSuccess, validateInput } from '~/server/utils/api'
import {
  getCamTemplate,
  listCamPeriods,
} from '~/server/utils/cam-payment-import'
import { getDatabasePool } from '~/server/utils/database'
import { getValidatedRuntimeConfig } from '~/server/utils/env'
import { setEventHeader } from '~/server/utils/http-event'
import { getQuerySafe } from '~/server/utils/master-data'

export default defineEventHandler(async (event) => {
  const { user } = await requirePermission(event, 'billing.manage')
  const { periodId } = validateInput(
    z.object({ periodId: z.string().uuid().optional() }),
    getQuerySafe(event),
  )
  const { betterAuthSecret, societyCode } = getValidatedRuntimeConfig()
  setEventHeader(event, 'cache-control', 'private, no-store')
  const client = await getDatabasePool().connect()
  try {
    if (!periodId)
      return createApiSuccess(
        event,
        await listCamPeriods(client, user.societyId),
      )
    const template = await getCamTemplate(
      client,
      {
        societyId: user.societyId,
        userId: user.id,
        secret: betterAuthSecret,
        societyCode,
      },
      periodId,
    )
    return createApiSuccess(event, template)
  } finally {
    client.release()
  }
})
