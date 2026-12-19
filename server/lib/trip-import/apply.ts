import { eq, inArray, and } from 'drizzle-orm'
import type { DailyItineraryItem, FlightLeg } from '#shared/types/trip'
import type { DB } from '../../utils/db'
import {
  trips, tripTags, tags, destinations, spots, media, mediaDestinations, mediaSpots,
  tripImages, contentBlocks, batches, tripImports
} from '../../database/schema'
import { sanitizeBlockData } from '../../utils/sanitize-html-content'
import { slugify, fallbackSlug, ensureUniqueSlug } from '../../utils/slug'
import { setTripDestinations, setTripSpots } from '../../utils/places'
import {
  FLIGHT_LEG_FIELDS,
  relativizeMediaUrls, inlineMediaUrls, blockHtmls,
  type ImportBlock, type PlaceRef, type TripImportPayload
} from './types'
import { planPlaces } from './validate'

async function linkMediaToSpot(db: DB, mediaId: number, spotId: number) {
  const hit = await db.select().from(mediaSpots).where(and(eq(mediaSpots.mediaId, mediaId), eq(mediaSpots.spotId, spotId))).get()
  if (!hit) await db.insert(mediaSpots).values({ mediaId, spotId }).run()
}

async function linkMediaToDestination(db: DB, mediaId: number, destinationId: number) {
  const hit = await db.select().from(mediaDestinations)
    .where(and(eq(mediaDestinations.mediaId, mediaId), eq(mediaDestinations.destinationId, destinationId))).get()
  if (!hit) await db.insert(mediaDestinations).values({ mediaId, destinationId }).run()
}

/** 匯入格式比儲存格式寬鬆（餐食、飯店可省略、景點小卡不用自己編 id），在這裡補齊 */
export function toBlockData(block: ImportBlock, spotId: (v: PlaceRef) => number | undefined) {
  switch (block.type) {
    case 'richtext':
    case 'highlights':
      return { html: relativizeMediaUrls(block.html) }
    case 'flight':
      return {
        legs: block.legs.map(leg => Object.fromEntries(FLIGHT_LEG_FIELDS.map(f => [f, leg[f] ?? ''])) as unknown as FlightLeg)
      }
    case 'daily_itinerary':
      return {
        items: block.items.map((item, i): DailyItineraryItem => {
          if (item.kind === 'day') {
            const resolvedSpotIds = [...new Set(
              (item.spotIds ?? []).map(spotId).filter((v): v is number => v !== undefined)
            )]
            return {
              kind: 'day',
              day: item.day,
              title: item.title,
              html: relativizeMediaUrls(item.html),
              ...(resolvedSpotIds.length ? { spotIds: resolvedSpotIds } : {}),
              meals: { breakfast: item.meals?.breakfast ?? '', lunch: item.meals?.lunch ?? '', dinner: item.meals?.dinner ?? '' },
              hotel: item.hotel ?? ''
            }
          }
          return {
            kind: 'spotCard',
            id: `import-${Date.now().toString(36)}-${i}`,
            spotId: spotId(item.spotId)!,
            ...(item.caption ? { caption: item.caption } : {}),
            ...(item.imageMediaId ? { imageMediaId: item.imageMediaId } : {})
          }
        })
      }
  }
}

/** 呼叫前必須先通過 validateTripImport */
export async function applyTripImport(db: DB, payload: TripImportPayload, importId?: number) {
  const plan = await planPlaces(db, payload as unknown as Record<string, unknown>)
  const createdDestIds: number[] = []
  const createdSpotIds: number[] = []
  const destIdByRef = new Map(plan.existingDest)
  const spotIdByRef = new Map(plan.existingSpot)
  const destId = (v: PlaceRef) => (typeof v === 'number' ? v : destIdByRef.get(v))
  const spotId = (v: PlaceRef) => (typeof v === 'number' ? v : spotIdByRef.get(v))
  let tripId: number | undefined

  try {
    // 地點：國家可能還沒建，城市要等它的 parent 有 id 才能建，所以分輪處理
    let pending = plan.newDests.filter(d => !destIdByRef.has(d.ref))
    while (pending.length) {
      const ready = pending.filter(d => d.parent === undefined || destId(d.parent) !== undefined)
      if (!ready.length) throw new Error('地點的上下層關係有循環，無法建立')
      for (const d of ready) {
        const row = await db.insert(destinations).values({
          slug: d.slug,
          name: d.name.trim(),
          type: d.type,
          parentId: d.parent !== undefined ? destId(d.parent)! : null,
          description: d.description?.trim() || null
        }).returning({ id: destinations.id }).get()
        createdDestIds.push(row.id)
        destIdByRef.set(d.ref, row.id)
      }
      pending = pending.filter(d => !ready.includes(d))
    }

    for (const s of plan.newSpots) {
      const requestedDestId = s.destination !== undefined ? destId(s.destination) ?? null : null
      let id = spotIdByRef.get(s.ref)
      let actualDestId = requestedDestId
      if (id === undefined) {
        const row = await db.insert(spots).values({
          slug: s.slug,
          name: s.name.trim(),
          destinationId: requestedDestId,
          description: s.description?.trim() || null,
          address: s.address?.trim() || null,
          coverMediaId: s.coverMediaId ?? null
        }).returning({ id: spots.id }).get()
        id = row.id
        createdSpotIds.push(id)
        spotIdByRef.set(s.ref, id)
      } else {
        // 既有景點：照片掛到景點實際所在的地點；封面與介紹只在原本沒有時才補上，不覆蓋人工填過的
        const existing = await db.select({ cover: spots.coverMediaId, destinationId: spots.destinationId, description: spots.description })
          .from(spots).where(eq(spots.id, id)).get()
        actualDestId = existing?.destinationId ?? requestedDestId
        if (s.coverMediaId && !existing?.cover) {
          await db.update(spots).set({ coverMediaId: s.coverMediaId }).where(eq(spots.id, id)).run()
        }
        if (s.description?.trim() && !existing?.description?.trim()) {
          await db.update(spots).set({ description: s.description.trim() }).where(eq(spots.id, id)).run()
        }
      }
      // 照片掛到景點與它實際所在的地點，景點頁、地點頁的相簿就會自動出現，其他行程也能重複使用
      const photos = [...new Set([...(s.coverMediaId ? [s.coverMediaId] : []), ...(s.mediaIds ?? [])])]
      for (const mediaId of photos) {
        await linkMediaToSpot(db, mediaId, id)
        if (actualDestId) await linkMediaToDestination(db, mediaId, actualDestId)
      }
    }

    const t = payload.trip
    const exists = async (s: string) => !!(await db.select({ id: trips.id }).from(trips).where(eq(trips.slug, s)).get())
    const slug = t.slug ?? await ensureUniqueSlug(slugify(t.title) || fallbackSlug('trip'), exists)

    const trip = await db.insert(trips).values({
      slug,
      title: t.title.trim(),
      summary: t.summary.trim(),
      days: t.days,
      status: 'draft',
      isFeatured: false,
      rank: 0,
      seoTitle: t.seoTitle?.trim() || null,
      seoDescription: t.seoDescription?.trim() || null
    }).returning().get()
    tripId = trip.id

    if (t.tagNames?.length) {
      const found = await db.select({ id: tags.id }).from(tags).where(inArray(tags.name, t.tagNames)).all()
      for (const tag of found) await db.insert(tripTags).values({ tripId: trip.id, tagId: tag.id }).run()
    }
    const tripDestIds = (t.destinationIds ?? []).map(destId).filter((v): v is number => v !== undefined)
    // 自動將每天 day.spotIds 與 spotCard.spotId 一併納入 trip_spots，確保行程景點關聯完整
    const blockSpotRefs = payload.blocks.flatMap(b => b.type === 'daily_itinerary'
      ? b.items.flatMap(it => it.kind === 'day' ? (it.spotIds ?? []) : [it.spotId])
      : [])
    const tripSpotIds = [...new Set(
      [...(t.spotIds ?? []), ...blockSpotRefs].map(spotId).filter((v): v is number => v !== undefined)
    )]
    if (tripDestIds.length) await setTripDestinations(db, trip.id, tripDestIds)
    if (tripSpotIds.length) await setTripSpots(db, trip.id, tripSpotIds)

    const imageIds = [
      ...(payload.coverMediaId ? [payload.coverMediaId] : []),
      ...(payload.galleryMediaIds ?? []).filter(id => id !== payload.coverMediaId)
    ]
    for (const [i, mediaId] of [...new Set(imageIds)].entries()) {
      await db.insert(tripImages).values({
        tripId: trip.id, mediaId, isCover: mediaId === payload.coverMediaId, sortOrder: i
      }).run()
    }

    for (const [i, block] of payload.blocks.entries()) {
      await db.insert(contentBlocks).values({
        tripId: trip.id,
        type: block.type,
        sortOrder: i,
        // 富文本會被前台用 v-html 原樣渲染，跟其他寫入路徑一樣一定要先清洗
        data: JSON.stringify(sanitizeBlockData(toBlockData(block, spotId)))
      }).run()
    }

    for (const b of payload.batches ?? []) {
      await db.insert(batches).values({
        tripId: trip.id,
        departureDate: b.departureDate,
        returnDate: b.returnDate,
        flightInfo: b.flightInfo || null,
        meetingPoint: b.meetingPoint || null,
        priceInfo: b.priceInfo || null,
        priceFrom: b.priceFrom ?? null,
        groupSize: b.groupSize ?? null
      }).run()
    }

    // 行程用到的所有照片（封面、相簿、內文插圖、景點小卡）都掛到主要地點，
    // 地點頁相簿會自動出現，之後同地區的行程也找得到這些照片
    if (tripDestIds[0]) {
      const inlineUrls = blockHtmls(payload.blocks).flatMap(inlineMediaUrls)
      const inlineIds = inlineUrls.length
        ? (await db.select({ id: media.id }).from(media).where(inArray(media.url, [...new Set(inlineUrls)])).all()).map(m => m.id)
        : []
      const cardIds = payload.blocks.flatMap(b => b.type === 'daily_itinerary'
        ? b.items.flatMap(it => (it.kind === 'spotCard' && it.imageMediaId ? [it.imageMediaId] : []))
        : [])
      for (const mediaId of new Set([...imageIds, ...inlineIds, ...cardIds])) {
        await linkMediaToDestination(db, mediaId, tripDestIds[0])
      }
    }

    if (importId) {
      await db.update(tripImports).set({ tripId: trip.id }).where(eq(tripImports.id, importId)).run()
    }

    return {
      trip,
      createdDestinations: plan.newDests.filter(d => createdDestIds.includes(destIdByRef.get(d.ref)!)).map(d => ({ id: destIdByRef.get(d.ref)!, name: d.name, slug: d.slug })),
      createdSpots: plan.newSpots.filter(s => createdSpotIds.includes(spotIdByRef.get(s.ref)!)).map(s => ({ id: spotIdByRef.get(s.ref)!, name: s.name, slug: s.slug })),
      reusedDestinations: [...plan.existingDest.values()],
      reusedSpots: [...plan.existingSpot.values()]
    }
  } catch (e) {
    // 不留半成品：行程底下的資料都是 ON DELETE CASCADE；這次新建的景點、地點一併刪掉
    if (tripId) await db.delete(trips).where(eq(trips.id, tripId)).run()
    if (createdSpotIds.length) await db.delete(spots).where(inArray(spots.id, createdSpotIds)).run()
    // 城市先刪、國家後刪（parent_id 是 SET NULL，順序其實不影響正確性，只是比較乾淨）
    for (const id of [...createdDestIds].reverse()) await db.delete(destinations).where(eq(destinations.id, id)).run()
    throw e
  }
}
