import { eq, desc } from 'drizzle-orm'
import { getDB } from '../../../utils/db'
import { tripImports } from '../../../database/schema'
import { newImportCode, getImportDetail } from '../../../utils/trip-import-jobs'
import { importActor } from '../../../utils/trip-import'

interface CreateImportBody {
  sourceName: string
  /** PDF 檔案內容的 SHA-256（hex），由瀏覽器計算 */
  sourceHash: string
}

/**
 * 建立一筆 PDF 匯入作業。同一份 PDF（hash 相同）已經匯入過就回傳原本那筆，
 * 前端據此提示「這份已經匯入過」，避免重複上傳圖片、重複建行程。
 */
export default defineEventHandler(async (event) => {
  const body = await readBody<CreateImportBody>(event)
  const sourceName = body?.sourceName?.trim()
  const sourceHash = body?.sourceHash?.trim().toLowerCase()
  if (!sourceName) throw createError({ statusCode: 400, statusMessage: '缺少檔名' })
  if (!sourceHash || !/^[0-9a-f]{64}$/.test(sourceHash)) {
    throw createError({ statusCode: 400, statusMessage: 'sourceHash 必須是 SHA-256 hex' })
  }

  const db = getDB(event)
  const existing = await db.select().from(tripImports)
    .where(eq(tripImports.sourceHash, sourceHash))
    .orderBy(desc(tripImports.id))
    .get()
  if (existing) return { existing: true, ...(await getImportDetail(db, existing.code))! }

  let code = newImportCode()
  // 31^6 ≈ 8.9 億種組合，撞到的機率極低，但 code 有 UNIQUE 約束，撞到就重抽
  while (await db.select({ id: tripImports.id }).from(tripImports).where(eq(tripImports.code, code)).get()) {
    code = newImportCode()
  }

  await db.insert(tripImports).values({
    code,
    sourceName,
    sourceHash,
    createdBy: importActor({ get: k => getRequestHeader(event, k) })
  }).run()

  return { existing: false, ...(await getImportDetail(db, code))! }
})
