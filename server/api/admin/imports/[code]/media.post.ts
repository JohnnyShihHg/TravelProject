import { eq, and } from 'drizzle-orm'
import { getDB } from '../../../../utils/db'
import { media, tripImportMedia } from '../../../../database/schema'
import { findImportByCode } from '../../../../utils/trip-import-jobs'

interface AttachBody {
  mediaId: number
  /** 圖片在 PDF 的第幾頁，AI 靠它對照該頁內文判斷圖片用途 */
  page?: number
}

/** 把已經上傳到媒體庫的圖片掛到匯入作業上（上傳本身走既有的 POST /api/admin/media） */
export default defineEventHandler(async (event) => {
  const body = await readBody<AttachBody>(event)
  if (!Number.isInteger(body?.mediaId) || body.mediaId <= 0) {
    throw createError({ statusCode: 400, statusMessage: '缺少 mediaId' })
  }
  const page = Number.isInteger(body.page) && body.page! > 0 ? body.page! : null

  const db = getDB(event)
  const job = await findImportByCode(db, getRouterParam(event, 'code') ?? '')
  if (!job) throw createError({ statusCode: 404, statusMessage: '找不到這個匯入代碼' })
  if (!await db.select({ id: media.id }).from(media).where(eq(media.id, body.mediaId)).get()) {
    throw createError({ statusCode: 404, statusMessage: `圖片 #${body.mediaId} 不存在` })
  }

  const dup = await db.select().from(tripImportMedia)
    .where(and(eq(tripImportMedia.importId, job.id), eq(tripImportMedia.mediaId, body.mediaId)))
    .get()
  if (dup) return dup

  const all = await db.select({ s: tripImportMedia.sortOrder }).from(tripImportMedia)
    .where(eq(tripImportMedia.importId, job.id)).all()
  return db.insert(tripImportMedia).values({
    importId: job.id,
    mediaId: body.mediaId,
    page,
    sortOrder: all.reduce((m, r) => Math.max(m, r.s), -1) + 1
  }).returning().get()
})
