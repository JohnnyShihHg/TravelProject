import { eq } from 'drizzle-orm'
import { getDB } from '../../../utils/db'
import { defineAuditedHandler } from '../../../utils/audit'
import { trips, tripTags, tags } from '../../../database/schema'
import { enrichTripDetail } from '../../../utils/trips'
import { setTripDestinations, setTripSpots } from '../../../utils/places'
import { assertValidSlug, requirePositiveIntParam } from '../../../utils/request'

interface UpdateTripBody {
  slug?: string
  title?: string
  summary?: string
  days?: number
  status?: 'draft' | 'published'
  isFeatured?: boolean
  badge?: string | null
  rank?: number
  seoTitle?: string | null
  seoDescription?: string | null
  tagNames?: string[]
  /** 覆寫地點關聯；第一個是主要地點（決定麵包屑路徑） */
  destinationIds?: number[]
  /** 覆寫景點關聯 */
  spotIds?: number[]
}

export default defineAuditedHandler((event) => {
  const id = requirePositiveIntParam(event, 'id')
  return { tables: { trips: ['id', id], tripDestinations: ['tripId', id], tripSpots: ['tripId', id], tripTags: ['tripId', id] } }
}, async (event) => {
  const id = requirePositiveIntParam(event, 'id')
  const body = (await readBody<UpdateTripBody>(event)) ?? {}

  const db = getDB(event)
  const existing = await db.select().from(trips).where(eq(trips.id, id)).get()
  if (!existing) throw createError({ statusCode: 404, statusMessage: '找不到行程' })

  const updates: Record<string, unknown> = { updatedAt: new Date().toISOString() }
  if (body.slug !== undefined) {
    // 只允許小寫英數與連字號——這是修中文 slug 壞資料（例如「北江」）的入口，不能再放中文進來
    const next = assertValidSlug(body.slug, '網址代稱')
    if (next !== existing.slug) {
      const dup = await db.select({ id: trips.id }).from(trips).where(eq(trips.slug, next)).get()
      if (dup) throw createError({ statusCode: 409, statusMessage: '這個網址代稱已經被使用' })
      updates.slug = next
    }
  }
  if (body.title !== undefined) {
    if (typeof body.title !== 'string' || !body.title.trim()) {
      throw createError({ statusCode: 400, statusMessage: '行程標題不能留空' })
    }
    updates.title = body.title.trim()
  }
  if (body.summary !== undefined) {
    if (typeof body.summary !== 'string') {
      throw createError({ statusCode: 400, statusMessage: '簡介必須是文字' })
    }
    updates.summary = body.summary
  }
  if (body.days !== undefined) {
    if (!Number.isInteger(body.days) || body.days < 1) {
      throw createError({ statusCode: 400, statusMessage: '天數必須是正整數' })
    }
    updates.days = body.days
  }
  if (body.status !== undefined) {
    if (body.status !== 'draft' && body.status !== 'published') {
      throw createError({ statusCode: 400, statusMessage: '不支援的行程狀態' })
    }
    updates.status = body.status
  }
  if (body.isFeatured !== undefined) updates.isFeatured = body.isFeatured
  // 空字串等同「不顯示標籤」，統一存成 null
  if (body.badge !== undefined) updates.badge = body.badge?.trim() || null
  if (body.rank !== undefined) updates.rank = body.rank
  // SEO 覆寫留空就存 null，前台會自動回退用 title / summary 產生
  if (body.seoTitle !== undefined) updates.seoTitle = body.seoTitle?.trim() || null
  if (body.seoDescription !== undefined) updates.seoDescription = body.seoDescription?.trim() || null

  await db.update(trips).set(updates).where(eq(trips.id, id)).run()

  if (body.tagNames !== undefined) {
    await db.delete(tripTags).where(eq(tripTags.tripId, id)).run()
    for (const name of body.tagNames) {
      const tag = await db.select().from(tags).where(eq(tags.name, name)).get()
      if (tag) await db.insert(tripTags).values({ tripId: id, tagId: tag.id }).run()
    }
  }

  // 陣列第一個是主要地點：一個行程可能跨多個城市，但麵包屑只能有一條路徑
  if (body.destinationIds !== undefined) await setTripDestinations(db, id, body.destinationIds)
  if (body.spotIds !== undefined) await setTripSpots(db, id, body.spotIds)

  const updated = (await db.select().from(trips).where(eq(trips.id, id)).get())!
  return enrichTripDetail(db, updated)
})
