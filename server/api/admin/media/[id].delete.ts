import { eq } from 'drizzle-orm'
import { getDB } from '../../../utils/db'
import { defineAuditedHandler } from '../../../utils/audit'
import {
  media, tripImages, destinations, spots, trips,
  heroImages, heroContent, contentBlocks, contentSnippets
} from '../../../database/schema'
import { deleteStoredImage } from '../../../utils/media'
import { requirePositiveIntParam } from '../../../utils/request'

function isMediaUsedInBlockData(raw: string, mediaId: number, r2Key: string, url: string): boolean {
  const matchesPath = (text: string) => text.includes(r2Key) || (!!url && text.includes(url))
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return matchesPath(raw)
  }
  if (!parsed || typeof parsed !== 'object') return false
  const obj = parsed as Record<string, unknown>
  if (typeof obj.html === 'string' && matchesPath(obj.html)) return true
  if (Array.isArray(obj.items)) {
    for (const item of obj.items) {
      if (!item || typeof item !== 'object') continue
      const it = item as Record<string, unknown>
      if (it.kind === 'spotCard' && typeof it.imageMediaId === 'number' && it.imageMediaId === mediaId) {
        return true
      }
      if (typeof it.html === 'string' && matchesPath(it.html)) return true
    }
  }
  if (Array.isArray(obj.days)) {
    for (const d of obj.days) {
      if (d && typeof d === 'object' && typeof (d as Record<string, unknown>).html === 'string') {
        if (matchesPath((d as Record<string, unknown>).html as string)) return true
      }
    }
  }
  return false
}

// media 被多個地方指到（外鍵 CASCADE／SET NULL，或 JSON 內文／景點小卡），
// 還在使用中就擋下來，說明是哪些內容在用它。
export default defineAuditedHandler((event) => {
  const id = requirePositiveIntParam(event, 'id')
  return { tables: { media: ['id', id], mediaDestinations: ['mediaId', id], mediaSpots: ['mediaId', id] } }
}, async (event) => {
  const id = requirePositiveIntParam(event, 'id')

  const db = getDB(event)
  const existing = await db.select().from(media).where(eq(media.id, id)).get()
  if (!existing) throw createError({ statusCode: 404, statusMessage: '找不到這張照片' })

  const [usedByTrips, coverOfDestinations, coverOfSpots, usedByHero, usedByOg, allBlocks, allSnippets] = await Promise.all([
    db.select({ title: trips.title })
      .from(tripImages)
      .innerJoin(trips, eq(tripImages.tripId, trips.id))
      .where(eq(tripImages.mediaId, id)).all(),
    db.select({ name: destinations.name }).from(destinations).where(eq(destinations.coverMediaId, id)).all(),
    db.select({ name: spots.name }).from(spots).where(eq(spots.coverMediaId, id)).all(),
    db.select({ page: heroImages.page }).from(heroImages).where(eq(heroImages.mediaId, id)).all(),
    db.select({ id: heroContent.id }).from(heroContent).where(eq(heroContent.ogMediaId, id)).all(),
    db.select({ id: contentBlocks.id, tripId: contentBlocks.tripId, data: contentBlocks.data }).from(contentBlocks).all(),
    db.select({ id: contentSnippets.id, name: contentSnippets.name, data: contentSnippets.data }).from(contentSnippets).all()
  ])

  const usedInBlocks = allBlocks.filter(b => isMediaUsedInBlockData(b.data, id, existing.r2Key, existing.url))
  const usedInSnippets = allSnippets.filter(s => isMediaUsedInBlockData(s.data, id, existing.r2Key, existing.url))

  const blockers: string[] = []
  if (usedByTrips.length) blockers.push(`${usedByTrips.length} 個行程的照片`)
  if (coverOfDestinations.length) blockers.push(`${coverOfDestinations.map(d => d.name).join('、')} 的封面`)
  if (coverOfSpots.length) blockers.push(`${coverOfSpots.map(s => s.name).join('、')} 的封面`)
  if (usedByHero.length) blockers.push('Hero 輪播圖')
  if (usedByOg.length) blockers.push('首頁分享圖（OG Image）')
  if (usedInBlocks.length) blockers.push(`${usedInBlocks.length} 個行程內容區塊`)
  if (usedInSnippets.length) blockers.push(`內容範本（${usedInSnippets.map(s => s.name).join('、')}）`)

  if (blockers.length) {
    throw createError({
      statusCode: 409,
      statusMessage: `無法刪除：這張照片正被用於${blockers.join('、')}。請先解除這些使用。`
    })
  }

  // 先刪資料庫紀錄（真正的來源），再盡力刪掉檔案；
  // media_destinations / media_spots 的關聯會 CASCADE 一起清掉，那只是標記不是內容。
  await db.delete(media).where(eq(media.id, id)).run()
  await deleteStoredImage(event, existing.r2Key)

  return { ok: true }
})
