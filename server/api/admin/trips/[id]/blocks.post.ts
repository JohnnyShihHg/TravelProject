import { eq } from 'drizzle-orm'
import { getDB } from '../../../../utils/db'
import { defineAuditedHandler } from '../../../../utils/audit'
import { contentBlocks, CONTENT_BLOCK_TYPES, trips } from '../../../../database/schema'
import type { ContentBlockType } from '../../../../database/schema'
import { defaultBlockData } from '../../../../utils/content-blocks'
import { sanitizeBlockData } from '../../../../utils/sanitize-html-content'
import { requirePositiveIntParam } from '../../../../utils/request'
import { enrichDailyItineraryBlocks } from '../../../../lib/trips/blocks'

interface CreateBlockBody {
  type: ContentBlockType
  data?: unknown
}

export default defineAuditedHandler(event => ({ tables: { contentBlocks: ['tripId', requirePositiveIntParam(event, 'id')] } }), async (event) => {
  const tripId = requirePositiveIntParam(event, 'id')
  const body = await readBody<Partial<CreateBlockBody>>(event)

  if (!body?.type || !CONTENT_BLOCK_TYPES.includes(body.type)) {
    throw createError({ statusCode: 400, statusMessage: '不支援的區塊類型' })
  }

  const db = getDB(event)
  const trip = await db.select({ id: trips.id }).from(trips).where(eq(trips.id, tripId)).get()
  if (!trip) throw createError({ statusCode: 404, statusMessage: '找不到行程' })

  const existingBlocks = await db.select().from(contentBlocks).where(eq(contentBlocks.tripId, tripId)).all()
  const maxSort = existingBlocks.reduce((max, b) => Math.max(max, b.sortOrder), -1)

  const row = await db.insert(contentBlocks).values({
    tripId,
    type: body.type,
    sortOrder: maxSort + 1,
    // 富文本會被前台用 v-html 原樣渲染，存進去之前一定要先清洗
    data: JSON.stringify(sanitizeBlockData(body.data ?? defaultBlockData(body.type)))
  }).returning().get()

  const [enriched] = await enrichDailyItineraryBlocks(db, [{ ...row, data: JSON.parse(row.data) }])
  return enriched!
})
