import { asc, eq, inArray } from 'drizzle-orm'
import type { DailyItineraryBlockData, EnrichedSpotSummary } from '#shared/types/trip'
import type { DB } from '../../utils/db'
import { contentBlocks, contentSnippets, media, spots } from '../../database/schema'
import { parseBlockData } from '../../utils/content-blocks'

async function getSpotsByIds(db: DB, spotIds: number[]) {
  if (spotIds.length === 0) return new Map<number, EnrichedSpotSummary>()
  const rows = await db
    .select({
      id: spots.id,
      slug: spots.slug,
      name: spots.name,
      description: spots.description,
      coverImageUrl: media.url
    })
    .from(spots)
    .leftJoin(media, eq(spots.coverMediaId, media.id))
    .where(inArray(spots.id, spotIds))
    .all()
  return new Map(rows.map(row => [row.id, row]))
}

async function getMediaUrlsByIds(db: DB, mediaIds: number[]) {
  if (mediaIds.length === 0) return new Map<number, string>()
  const rows = await db.select({ id: media.id, url: media.url }).from(media).where(inArray(media.id, mediaIds)).all()
  return new Map(rows.map(r => [r.id, r.url]))
}

/**
 * 每日行程的 day.spotIds 與景點小卡在 D1 裡只存 spotId／可選的覆寫欄位，
 * 前台需要的 slug／名稱／圖片／完整介紹要在這裡補齊，這樣 TripDetail 回應本身就是自足的，
 * 前台不用再打一次 /api/spots。
 */
export async function enrichDailyItineraryBlocks<T extends { type: string, data: unknown }>(db: DB, blocks: T[]): Promise<T[]> {
  const spotIds = new Set<number>()
  const imageMediaIds = new Set<number>()
  for (const block of blocks) {
    if (block.type !== 'daily_itinerary') continue
    for (const item of (block.data as DailyItineraryBlockData).items) {
      if (item.kind === 'day' && Array.isArray(item.spotIds)) {
        for (const id of item.spotIds) {
          if (Number.isInteger(id) && id > 0) spotIds.add(id)
        }
      } else if (item.kind === 'spotCard') {
        spotIds.add(item.spotId)
        if (item.imageMediaId) imageMediaIds.add(item.imageMediaId)
      }
    }
  }
  if (spotIds.size === 0) return blocks

  const [spotById, imageUrlById] = await Promise.all([
    getSpotsByIds(db, [...spotIds]),
    getMediaUrlsByIds(db, [...imageMediaIds])
  ])
  return blocks.map((block) => {
    if (block.type !== 'daily_itinerary') return block
    const data = block.data as DailyItineraryBlockData
    return {
      ...block,
      data: {
        items: data.items.map((item) => {
          if (item.kind === 'day') {
            if (!Array.isArray(item.spotIds) || item.spotIds.length === 0) return item
            const daySpots = item.spotIds
              .map(id => spotById.get(id))
              .filter((s): s is EnrichedSpotSummary => !!s)
            return { ...item, spots: daySpots }
          }
          const spot = spotById.get(item.spotId)
          return {
            ...item,
            spot: spot ? { slug: spot.slug, name: spot.name, description: spot.description, coverImageUrl: spot.coverImageUrl } : undefined,
            imageUrl: item.imageMediaId ? imageUrlById.get(item.imageMediaId) : undefined
          }
        })
      }
    }
  })
}

export async function getTripBlocks(db: DB, tripId: number) {
  const rows = await db
    .select()
    .from(contentBlocks)
    .where(eq(contentBlocks.tripId, tripId))
    .orderBy(asc(contentBlocks.sortOrder))
    .all()

  // reference 模式的區塊要讀範本的即時內容，不是自己存的那份（那份只是範本被刪掉時的 fallback）。
  const snippetIds = [...new Set(rows.map(r => r.snippetId).filter((id): id is number => id !== null))]
  const snippets = snippetIds.length
    ? await db.select().from(contentSnippets).where(inArray(contentSnippets.id, snippetIds)).all()
    : []
  const snippetById = new Map(snippets.map(s => [s.id, s]))

  const parsed = rows.map((row) => {
    const snippet = row.snippetId !== null ? snippetById.get(row.snippetId) : undefined
    return { ...row, data: parseBlockData(snippet ? snippet.data : row.data) }
  })

  return enrichDailyItineraryBlocks(db, parsed)
}

function stripHtml(html: string) {
  return html.replace(/<[^>]*>/g, ' ')
}

export async function getTripSearchText(db: DB, tripId: number) {
  const blocks = await getTripBlocks(db, tripId)
  return blocks.map((block) => {
    if (block.type === 'richtext' || block.type === 'highlights') {
      return stripHtml((block.data as { html: string }).html)
    }
    if (block.type === 'daily_itinerary') {
      const data = block.data as DailyItineraryBlockData
      return data.items
        .map((item) => {
          if (item.kind !== 'day') return ''
          const spotText = (item.spots ?? []).map(s => `${s.name} ${s.description ?? ''}`).join(' ')
          return `${item.title} ${stripHtml(item.html)} ${spotText}`
        })
        .join(' ')
    }
    return ''
  }).join(' ')
}
