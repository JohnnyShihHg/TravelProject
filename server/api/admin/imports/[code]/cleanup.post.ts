import { eq } from 'drizzle-orm'
import { getDB } from '../../../../utils/db'
import { defineAuditedHandler } from '../../../../utils/audit'
import { media, tripImports, tripImportMedia } from '../../../../database/schema'
import { deleteStoredImage } from '../../../../utils/media'
import { findImportByCode, findUnusedMedia, dropImagesFromContent } from '../../../../utils/trip-import-jobs'

interface CleanupBody {
  /** true 只列出會被刪的圖片，不實際刪除 */
  dryRun?: boolean
}

/**
 * 行程建好後，刪掉這次匯入上傳、但網站上沒有任何地方用到的圖片
 * （例如純圖片 PDF 的整頁投影片，AI 另外裁了照片來用）。
 * 只在已經建出行程之後才能執行：還沒建行程時所有圖片都「沒用到」，會被全部刪光。
 */
export default defineAuditedHandler(() => ({ tables: { media: 'all', mediaDestinations: 'all', mediaSpots: 'all' } }), async (event) => {
  const body = (await readBody<CleanupBody>(event).catch(() => null)) ?? {}
  const db = getDB(event)
  const job = await findImportByCode(db, getRouterParam(event, 'code') ?? '')
  if (!job) throw createError({ statusCode: 404, statusMessage: '找不到這個匯入代碼' })
  if (!job.tripId) {
    throw createError({ statusCode: 409, statusMessage: '這個匯入代碼還沒建立行程，建好行程後才能清理沒用到的圖片' })
  }

  const ids = (await db.select({ id: tripImportMedia.mediaId }).from(tripImportMedia)
    .where(eq(tripImportMedia.importId, job.id)).all()).map(r => r.id)
  const unused = await findUnusedMedia(db, ids)
  const result = { dryRun: !!body.dryRun, removed: unused.map(m => ({ mediaId: m.id, url: m.url })), kept: ids.length - unused.length }
  if (body.dryRun || !unused.length) return result

  // 先刪資料庫紀錄（trip_import_media 會 CASCADE），再盡力刪檔案
  for (const m of unused) {
    await db.delete(media).where(eq(media.id, m.id)).run()
    await deleteStoredImage(event, m.r2Key)
  }
  await db.update(tripImports)
    .set({ content: dropImagesFromContent(job.content, new Set(unused.map(m => m.id))) })
    .where(eq(tripImports.id, job.id)).run()

  return result
})
