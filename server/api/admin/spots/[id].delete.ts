import { eq } from 'drizzle-orm'
import { getDB } from '../../../utils/db'
import { defineAuditedHandler } from '../../../utils/audit'
import { contentBlocks, spots, tripSpots } from '../../../database/schema'
import { requirePositiveIntParam } from '../../../utils/request'

// 與目的地一樣：還被行程用到就擋下來，不做靜默的連鎖刪除
// （trip_spots 的外鍵是 CASCADE，直接刪會讓行程無聲無息少掉景點）。
export default defineAuditedHandler((event) => {
  const id = requirePositiveIntParam(event, 'id')
  return { tables: { spots: ['id', id], mediaSpots: ['spotId', id] } }
}, async (event) => {
  const id = requirePositiveIntParam(event, 'id')

  const db = getDB(event)
  const existing = await db.select().from(spots).where(eq(spots.id, id)).get()
  if (!existing) throw createError({ statusCode: 404, statusMessage: '找不到這個景點' })

  const [linkedTrips, itineraryBlocks] = await Promise.all([
    db.select({ tripId: tripSpots.tripId }).from(tripSpots).where(eq(tripSpots.spotId, id)).all(),
    db.select({ tripId: contentBlocks.tripId, data: contentBlocks.data })
      .from(contentBlocks).where(eq(contentBlocks.type, 'daily_itinerary')).all()
  ])

  const usedTripIds = new Set(linkedTrips.map(t => t.tripId))
  for (const block of itineraryBlocks) {
    try {
      const parsed = JSON.parse(block.data) as { items?: { kind?: string, spotId?: unknown, spotIds?: unknown[] }[] }
      const hit = (parsed.items ?? []).some(it =>
        (it.kind === 'spotCard' && it.spotId === id)
        || (it.kind === 'day' && Array.isArray(it.spotIds) && it.spotIds.includes(id))
      )
      if (hit) usedTripIds.add(block.tripId)
    } catch {
      // 忽略損壞的 JSON
    }
  }

  if (usedTripIds.size) {
    throw createError({
      statusCode: 409,
      statusMessage: `無法刪除「${existing.name}」：${usedTripIds.size} 個行程使用中。請先從那些行程移除這個景點。`
    })
  }

  // 只剩照片關聯時可以刪，media_spots 會 CASCADE 清掉（照片本身不會被刪）
  await db.delete(spots).where(eq(spots.id, id)).run()
  return { ok: true }
})
