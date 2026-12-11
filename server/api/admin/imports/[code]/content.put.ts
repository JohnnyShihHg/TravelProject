import { eq } from 'drizzle-orm'
import { getDB } from '../../../../utils/db'
import { tripImports } from '../../../../database/schema'
import { findImportByCode, parseImportContent } from '../../../../utils/trip-import-jobs'

/** 純文字內容，10 頁的行程表大約 20KB；設上限避免誤送整包 PDF 進來 */
const MAX_CONTENT_BYTES = 512 * 1024

/**
 * 存入 PDF 依順序拆出的文字與圖片（圖片要先上傳、換成 mediaId）。
 * 後台「匯入 PDF」頁與本機 MCP 的 ingest_pdf 都走這支。
 */
export default defineEventHandler(async (event) => {
  const body = await readBody<{ content: unknown }>(event)
  if (JSON.stringify(body?.content ?? null).length > MAX_CONTENT_BYTES) {
    throw createError({ statusCode: 413, statusMessage: '內容過大' })
  }
  const content = parseImportContent(body?.content)
  if (!content) throw createError({ statusCode: 400, statusMessage: '內容格式不正確' })

  const db = getDB(event)
  const job = await findImportByCode(db, getRouterParam(event, 'code') ?? '')
  if (!job) throw createError({ statusCode: 404, statusMessage: '找不到這個匯入代碼' })

  await db.update(tripImports).set({ content: JSON.stringify(content) }).where(eq(tripImports.id, job.id)).run()
  return { ok: true }
})
