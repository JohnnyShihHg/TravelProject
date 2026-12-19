import { eq, and } from 'drizzle-orm'
import { getDB } from '../../../../../utils/db'
import { defineAuditedHandler } from '../../../../../utils/audit'
import { contentBlocks, trips } from '../../../../../database/schema'
import { requirePositiveIntParam } from '../../../../../utils/request'

interface ReorderBody {
  blockIds: number[]
}

export default defineAuditedHandler(event => ({ tables: { contentBlocks: ['tripId', requirePositiveIntParam(event, 'id')] } }), async (event) => {
  const tripId = requirePositiveIntParam(event, 'id')
  const body = await readBody<Partial<ReorderBody>>(event)
  if (!Array.isArray(body?.blockIds) || !body.blockIds.every(id => typeof id === 'number' && Number.isInteger(id) && id > 0)) {
    throw createError({ statusCode: 400, statusMessage: 'blockIds 必須是正整數陣列' })
  }

  const db = getDB(event)
  const trip = await db.select({ id: trips.id }).from(trips).where(eq(trips.id, tripId)).get()
  if (!trip) throw createError({ statusCode: 404, statusMessage: '找不到行程' })

  for (const [index, blockId] of body.blockIds.entries()) {
    await db.update(contentBlocks)
      .set({ sortOrder: index })
      .where(and(eq(contentBlocks.id, blockId), eq(contentBlocks.tripId, tripId)))
      .run()
  }

  return { ok: true }
})
