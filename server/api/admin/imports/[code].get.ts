import { getDB } from '../../../utils/db'
import { getImportDetail } from '../../../utils/trip-import-jobs'

export default defineEventHandler(async (event) => {
  const detail = await getImportDetail(getDB(event), getRouterParam(event, 'code') ?? '')
  if (!detail) throw createError({ statusCode: 404, statusMessage: '找不到這個匯入代碼' })
  return detail
})
