import { eq } from 'drizzle-orm'
import { getDB } from '../../../utils/db'
import { defineAuditedHandler } from '../../../utils/audit'
import { contentBlocks } from '../../../database/schema'
import { sanitizeBlockData } from '../../../utils/sanitize-html-content'
import { requirePositiveIntParam } from '../../../utils/request'
import { enrichDailyItineraryBlocks } from '../../../lib/trips/blocks'

interface UpdateBlockBody {
  data: unknown
}

export default defineAuditedHandler(event => ({ tables: { contentBlocks: ['id', requirePositiveIntParam(event, 'id')] } }), async (event) => {
  const id = requirePositiveIntParam(event, 'id')
  const body = await readBody<Partial<UpdateBlockBody>>(event)
  if (body?.data === undefined) {
    throw createError({ statusCode: 400, statusMessage: '缺少區塊內容 data' })
  }

  const db = getDB(event)
  const existing = await db.select({ id: contentBlocks.id }).from(contentBlocks).where(eq(contentBlocks.id, id)).get()
  if (!existing) throw createError({ statusCode: 404, statusMessage: '找不到區塊' })

  // 富文本會被前台用 v-html 原樣渲染，存進去之前一定要先清洗
  await db.update(contentBlocks)
    .set({ data: JSON.stringify(sanitizeBlockData(body.data)) })
    .where(eq(contentBlocks.id, id))
    .run()

  const row = (await db.select().from(contentBlocks).where(eq(contentBlocks.id, id)).get())!
  const [enriched] = await enrichDailyItineraryBlocks(db, [{ ...row, data: JSON.parse(row.data) }])
  return enriched!
})
