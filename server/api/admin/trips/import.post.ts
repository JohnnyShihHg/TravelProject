import { eq } from 'drizzle-orm'
import { getDB } from '../../../utils/db'
import { defineAuditedHandler } from '../../../utils/audit'
import { trips } from '../../../database/schema'
import { validateTripImport, applyTripImport, type TripImportPayload } from '../../../utils/trip-import'
import { findImportByCode } from '../../../utils/trip-import-jobs'

/**
 * 一次建立完整行程（給 AI／MCP 用），格式見 server/utils/trip-import.ts。
 *
 * - body.dryRun = true：只驗證，不寫入。回傳 errors / warnings 讓呼叫端修正。
 * - 行程一律建成草稿，發布必須由人到後台按；newDestinations / newSpots 會直接建立（同名或同代稱的沿用既有）。
 * - 帶 importCode 時，同一份 PDF 已經建過行程就回 409，不會建出第二個。
 */
export default defineAuditedHandler(() => ({
  tables: { destinations: 'all', spots: 'all', mediaDestinations: 'all', mediaSpots: 'all', tripImports: 'all' },
  createdTripId: r => (r as { tripId?: number }).tripId
}), async (event) => {
  const body = await readBody<TripImportPayload & { dryRun?: boolean }>(event)
  const db = getDB(event)

  const { errors, warnings } = await validateTripImport(db, body)

  let importId: number | undefined
  if (body && typeof body.importCode === 'string') {
    const job = await findImportByCode(db, body.importCode)
    if (!job) {
      errors.push({ path: 'importCode', message: `找不到匯入代碼 ${body.importCode}` })
    } else {
      importId = job.id
      const existingTrip = job.tripId
        ? await db.select({ id: trips.id, title: trips.title }).from(trips).where(eq(trips.id, job.tripId)).get()
        : undefined
      if (existingTrip) {
        throw createError({
          statusCode: 409,
          statusMessage: `這份 PDF 已經建立過行程 #${existingTrip.id}「${existingTrip.title}」，請到後台修改那個行程，或先刪除它再重新匯入`,
          data: { tripId: existingTrip.id }
        })
      }
    }
  }

  if (errors.length) {
    // dryRun 時錯誤是正常結果，不算請求失敗
    if (body?.dryRun) return { ok: false, dryRun: true, errors, warnings }
    throw createError({ statusCode: 422, statusMessage: '匯入資料有誤，未寫入任何內容', data: { errors, warnings } })
  }
  if (body.dryRun) return { ok: true, dryRun: true, errors, warnings }

  const { trip, ...places } = await applyTripImport(db, body, importId)
  return {
    ok: true,
    dryRun: false,
    tripId: trip.id,
    slug: trip.slug,
    status: trip.status,
    ...places,
    editUrl: `/admin/trips/${trip.id}`,
    previewUrl: `/admin/trips/${trip.id}/preview`,
    warnings
  }
})
