import { eq, asc, inArray } from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'
import { todayInTaiwan } from '#shared/utils/date.js'
import type { DB } from './db'
import { trips, batches, tags, tripTags, destinations, tripDestinations, spots, tripSpots, media, tripImages } from '../database/schema'
import { getTripBlocks, getTripSearchText } from '../lib/trips/blocks'

export { getTripBlocks, getTripSearchText }

// batches 的原始 select() 本來就含 tripId（TripBatch 型別的一部分），保留不動。
// tags/destinations/spots/images 的原始單筆查詢從不 select tripId，這裡分組後也要拿掉，
// 否則批次版本的回傳形狀會多一個欄位，跟 enrichTripDetail（單一行程）對不上。
function groupBy<T>(rows: T[], keyFn: (row: T) => number): Map<number, T[]> {
  const map = new Map<number, T[]>()
  for (const row of rows) {
    const key = keyFn(row)
    const list = map.get(key)
    if (list) list.push(row)
    else map.set(key, [row])
  }
  return map
}

function groupByStripped<T extends { tripId: number }>(rows: T[]): Map<number, Omit<T, 'tripId'>[]> {
  const map = new Map<number, Omit<T, 'tripId'>[]>()
  for (const { tripId, ...rest } of rows) {
    const list = map.get(tripId)
    if (list) list.push(rest)
    else map.set(tripId, [rest])
  }
  return map
}

async function getTripTagsBatched(db: DB, tripIds: number[]) {
  const rows = await db
    .select({ tripId: tripTags.tripId, id: tags.id, slug: tags.slug, name: tags.name })
    .from(tripTags)
    .innerJoin(tags, eq(tripTags.tagId, tags.id))
    .where(inArray(tripTags.tripId, tripIds))
    .all()
  return groupByStripped(rows)
}

async function getTripDestinationsBatched(db: DB, tripIds: number[]) {
  // 城市要一併帶出所屬國家，麵包屑（首頁 › 日本 › 京都 › 行程）才有得組
  const parent = alias(destinations, 'parent')
  const rows = await db
    .select({
      tripId: tripDestinations.tripId,
      id: destinations.id,
      slug: destinations.slug,
      name: destinations.name,
      type: destinations.type,
      parentId: destinations.parentId,
      isDomestic: destinations.isDomestic,
      description: destinations.description,
      coverImageUrl: media.url,
      rank: destinations.rank,
      isPrimary: tripDestinations.isPrimary,
      parentSlug: parent.slug,
      parentName: parent.name,
      parentIsDomestic: parent.isDomestic
    })
    .from(tripDestinations)
    .innerJoin(destinations, eq(tripDestinations.destinationId, destinations.id))
    .leftJoin(parent, eq(destinations.parentId, parent.id))
    .leftJoin(media, eq(destinations.coverMediaId, media.id))
    .where(inArray(tripDestinations.tripId, tripIds))
    .orderBy(asc(destinations.rank))
    .all()

  const mapped = rows.map(({ parentSlug, parentName, parentIsDomestic, ...d }) => ({
    ...d,
    parent: d.parentId && parentSlug && parentName
      ? { id: d.parentId, slug: parentSlug, name: parentName, isDomestic: parentIsDomestic ?? false }
      : null
  }))
  return groupByStripped(mapped)
}

async function getTripSpotsBatched(db: DB, tripIds: number[]) {
  const rows = await db
    .select({
      tripId: tripSpots.tripId,
      id: spots.id,
      slug: spots.slug,
      name: spots.name,
      destinationId: spots.destinationId,
      description: spots.description,
      address: spots.address,
      lat: spots.lat,
      lng: spots.lng,
      coverImageUrl: media.url
    })
    .from(tripSpots)
    .innerJoin(spots, eq(tripSpots.spotId, spots.id))
    .leftJoin(media, eq(spots.coverMediaId, media.id))
    .where(inArray(tripSpots.tripId, tripIds))
    .orderBy(asc(spots.name))
    .all()
  return groupByStripped(rows)
}

async function getTripBatchesBatched(db: DB, tripIds: number[]) {
  const rows = await db
    .select()
    .from(batches)
    .where(inArray(batches.tripId, tripIds))
    .orderBy(asc(batches.departureDate))
    .all()
  return groupBy(rows, r => r.tripId)
}

async function getTripImagesBatched(db: DB, tripIds: number[]) {
  const rows = await db
    .select({
      tripId: tripImages.tripId,
      id: tripImages.id,
      mediaId: tripImages.mediaId,
      isCover: tripImages.isCover,
      sortOrder: tripImages.sortOrder,
      url: media.url
    })
    .from(tripImages)
    .innerJoin(media, eq(tripImages.mediaId, media.id))
    .where(inArray(tripImages.tripId, tripIds))
    .orderBy(asc(tripImages.sortOrder))
    .all()
  return groupByStripped(rows)
}

export async function enrichTripsBatched(db: DB, rows: (typeof trips.$inferSelect)[]) {
  if (rows.length === 0) return []

  const ids = rows.map(t => t.id)
  const [tagsMap, destinationsMap, spotsMap, batchesMap, imagesMap] = await Promise.all([
    getTripTagsBatched(db, ids),
    getTripDestinationsBatched(db, ids),
    getTripSpotsBatched(db, ids),
    getTripBatchesBatched(db, ids),
    getTripImagesBatched(db, ids)
  ])

  const today = todayInTaiwan()

  return rows.map((trip) => {
    const tripTagList = tagsMap.get(trip.id) ?? []
    const tripDestinationList = destinationsMap.get(trip.id) ?? []
    const tripSpotList = spotsMap.get(trip.id) ?? []
    const tripBatches = batchesMap.get(trip.id) ?? []
    const images = imagesMap.get(trip.id) ?? []
    const cover = images.find(i => i.isCover) ?? images[0] ?? null
    const nextBatch = tripBatches.find(b => b.departureDate >= today) ?? null

    return {
      ...trip,
      tags: tripTagList,
      destinations: tripDestinationList,
      spots: tripSpotList,
      batches: tripBatches,
      images,
      coverImageUrl: cover?.url ?? null,
      nextBatch,
      // 有出過團、但所有梯次都出發了。不是資料庫欄位，補上新日期就自動變回招募中
      isEnded: tripBatches.length > 0 && !nextBatch,
      primaryDestination: tripDestinationList.find(d => d.isPrimary) ?? tripDestinationList[0] ?? null
    }
  })
}

export async function enrichTrip(db: DB, trip: typeof trips.$inferSelect) {
  const [enriched] = await enrichTripsBatched(db, [trip])
  return enriched!
}

/**
 * 行程是不是國內線。isDomestic 只設在國家上，所以城市要看它的 parent
 * —— 只掛「京都」沒掛「日本」的行程也要能正確判斷。
 *
 * 回傳 null 代表這個行程還沒掛任何地點，無法判斷（呼叫端自行決定要不要顯示）。
 */
export function isDomesticTrip(
  trip: { destinations: { type: string, isDomestic: boolean, parent: { isDomestic: boolean } | null }[] }
): boolean | null {
  if (trip.destinations.length === 0) return null
  return trip.destinations.some(d => (d.type === 'country' ? d.isDomestic : d.parent?.isDomestic ?? false))
}

export async function enrichTripDetail(db: DB, trip: typeof trips.$inferSelect) {
  const [summary, blocks] = await Promise.all([
    enrichTrip(db, trip),
    getTripBlocks(db, trip.id)
  ])
  return { ...summary, blocks }
}

/** 已上架的行程。已結束的仍然公開（客人可以詢問下次出團），但一律排在招募中的後面 */
export async function listPublishedTrips(db: DB) {
  const rows = await db.select().from(trips).where(eq(trips.status, 'published')).all()
  const items = await enrichTripsBatched(db, rows)
  return items.sort((a, b) => Number(a.isEnded) - Number(b.isEnded))
}
