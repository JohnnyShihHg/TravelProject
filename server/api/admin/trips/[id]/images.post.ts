import { eq, and } from 'drizzle-orm'
import { getDB } from '../../../../utils/db'
import { defineAuditedHandler } from '../../../../utils/audit'
import { media, tripImages, trips } from '../../../../database/schema'
import { requirePositiveIntParam } from '../../../../utils/request'

interface AttachImageBody {
  mediaId: number
  isCover?: boolean
}

export default defineAuditedHandler(event => ({ tables: { tripImages: ['tripId', requirePositiveIntParam(event, 'id')] } }), async (event) => {
  const tripId = requirePositiveIntParam(event, 'id')
  const body = await readBody<Partial<AttachImageBody>>(event)
  if (!Number.isInteger(body?.mediaId) || (body.mediaId as number) <= 0) {
    throw createError({ statusCode: 400, statusMessage: '缺少有效的 mediaId' })
  }
  const mediaId = body.mediaId as number

  const db = getDB(event)
  const [trip, mediaRow] = await Promise.all([
    db.select({ id: trips.id }).from(trips).where(eq(trips.id, tripId)).get(),
    db.select({ id: media.id }).from(media).where(eq(media.id, mediaId)).get()
  ])
  if (!trip) throw createError({ statusCode: 404, statusMessage: '找不到行程' })
  if (!mediaRow) throw createError({ statusCode: 404, statusMessage: '找不到這張照片' })

  if (body.isCover === true) {
    await db.update(tripImages).set({ isCover: false }).where(eq(tripImages.tripId, tripId)).run()
  }

  const existing = await db.select().from(tripImages)
    .where(and(eq(tripImages.tripId, tripId), eq(tripImages.mediaId, mediaId)))
    .get()
  if (existing) {
    // 只有明確傳入 isCover 時才更新，避免省略時把原本的封面狀態清掉
    if (body.isCover !== undefined) {
      await db.update(tripImages).set({ isCover: !!body.isCover }).where(eq(tripImages.id, existing.id)).run()
      return db.select().from(tripImages).where(eq(tripImages.id, existing.id)).get()
    }
    return existing
  }

  const allImages = await db.select().from(tripImages).where(eq(tripImages.tripId, tripId)).all()
  const maxSort = allImages.reduce((max, i) => Math.max(max, i.sortOrder), -1)

  return db.insert(tripImages).values({
    tripId,
    mediaId,
    isCover: !!body.isCover,
    sortOrder: maxSort + 1
  }).returning().get()
})
