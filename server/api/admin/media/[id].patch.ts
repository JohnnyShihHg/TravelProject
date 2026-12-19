import { eq, inArray } from 'drizzle-orm'
import { getDB } from '../../../utils/db'
import { defineAuditedHandler } from '../../../utils/audit'
import { destinations, media, spots } from '../../../database/schema'
import { setMediaLinks } from '../../../utils/media-links'
import { requirePositiveIntParam } from '../../../utils/request'

interface UpdateMediaBody {
  /** 覆寫這張照片掛的地點；省略代表不動 */
  destinationIds?: number[]
  /** 覆寫這張照片掛的景點；省略代表不動 */
  spotIds?: number[]
}

// 掛上關聯之後，對應的 /destinations/[slug]、/spots/[slug] 相簿會自動出現這張照片
export default defineAuditedHandler((event) => {
  const id = requirePositiveIntParam(event, 'id')
  return { tables: { mediaDestinations: ['mediaId', id], mediaSpots: ['mediaId', id] } }
}, async (event) => {
  const id = requirePositiveIntParam(event, 'id')
  const body = (await readBody<UpdateMediaBody>(event)) ?? {}

  if (body.destinationIds !== undefined) {
    if (!Array.isArray(body.destinationIds) || !body.destinationIds.every(n => Number.isInteger(n) && n > 0)) {
      throw createError({ statusCode: 400, statusMessage: 'destinationIds 必須是正整數陣列' })
    }
  }
  if (body.spotIds !== undefined) {
    if (!Array.isArray(body.spotIds) || !body.spotIds.every(n => Number.isInteger(n) && n > 0)) {
      throw createError({ statusCode: 400, statusMessage: 'spotIds 必須是正整數陣列' })
    }
  }

  const db = getDB(event)
  const existing = await db.select().from(media).where(eq(media.id, id)).get()
  if (!existing) throw createError({ statusCode: 404, statusMessage: '找不到這張照片' })

  if (body.destinationIds?.length) {
    const uniqueDestIds = [...new Set(body.destinationIds)]
    const found = await db.select({ id: destinations.id }).from(destinations)
      .where(inArray(destinations.id, uniqueDestIds)).all()
    if (found.length !== uniqueDestIds.length) {
      throw createError({ statusCode: 400, statusMessage: '包含不存在的地點 id' })
    }
  }
  if (body.spotIds?.length) {
    const uniqueSpotIds = [...new Set(body.spotIds)]
    const found = await db.select({ id: spots.id }).from(spots)
      .where(inArray(spots.id, uniqueSpotIds)).all()
    if (found.length !== uniqueSpotIds.length) {
      throw createError({ statusCode: 400, statusMessage: '包含不存在的景點 id' })
    }
  }

  const updated = await setMediaLinks(db, id, {
    destinationIds: body.destinationIds,
    spotIds: body.spotIds
  })
  return updated ?? { ...existing, destinations: [], spots: [] }
})
