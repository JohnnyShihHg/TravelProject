import { eq } from 'drizzle-orm'
import { getDB } from '../utils/db'
import {
  trips, batches, tags, tripTags, destinations, tripDestinations,
  spots, tripSpots, media, mediaDestinations, mediaSpots, tripImages,
  contactSubmissions, heroContent, heroImages, contentBlocks, contentSnippets
} from './schema'
import { DESTINATIONS, SPOTS, TAGS, TRIPS, SNIPPETS, placeholderImage } from './seed-data'

export async function seed() {
  const db = getDB()
  const existing = await db.select().from(trips).limit(1).all()
  if (existing.length > 0) return

  // 國家要先建，城市的 parentId 才有得指
  const destIdBySlug = new Map<string, number>()
  for (const pass of ['country', 'city'] as const) {
    for (const d of DESTINATIONS.filter(d => d.type === pass)) {
      const row = await db.insert(destinations).values({
        slug: d.slug,
        name: d.name,
        type: d.type,
        parentId: d.parentSlug ? destIdBySlug.get(d.parentSlug) ?? null : null,
        isDomestic: d.isDomestic ?? false,
        description: d.description,
        rank: d.rank
      }).returning().get()
      destIdBySlug.set(d.slug, row.id)
    }
  }

  const spotIdBySlug = new Map<string, number>()
  for (const s of SPOTS) {
    const row = await db.insert(spots).values({
      slug: s.slug,
      name: s.name,
      destinationId: destIdBySlug.get(s.destinationSlug) ?? null,
      description: s.description,
      address: s.address ?? null,
      lat: s.lat ?? null,
      lng: s.lng ?? null
    }).returning().get()
    spotIdBySlug.set(s.slug, row.id)
  }

  const tagIdByName = new Map<string, number>()
  for (const t of TAGS) {
    const row = await db.insert(tags).values(t).returning().get()
    tagIdByName.set(t.name, row.id)
  }

  for (const trip of TRIPS) {
    const tripRow = await db.insert(trips).values({
      slug: trip.slug,
      title: trip.title,
      summary: trip.summary,
      days: trip.days,
      status: trip.status,
      isFeatured: trip.isFeatured,
      rank: trip.rank
      // seoTitle / seoDescription 刻意留空：前台會自動用 title / summary 產生 meta，
      // 這裡不填才能驗證預設推導的行為是對的
    }).returning().get()

    // 第一個地點是主要地點，決定麵包屑路徑
    for (const [index, slug] of trip.destinationSlugs.entries()) {
      const destinationId = destIdBySlug.get(slug)
      if (destinationId) {
        await db.insert(tripDestinations).values({
          tripId: tripRow.id, destinationId, isPrimary: index === 0
        }).run()
      }
    }

    for (const slug of trip.spotSlugs) {
      const spotId = spotIdBySlug.get(slug)
      if (spotId) await db.insert(tripSpots).values({ tripId: tripRow.id, spotId }).run()
    }

    for (const name of trip.tagNames) {
      const tagId = tagIdByName.get(name)
      if (tagId) await db.insert(tripTags).values({ tripId: tripRow.id, tagId }).run()
    }

    for (const batch of trip.batches) {
      await db.insert(batches).values({ tripId: tripRow.id, ...batch }).run()
    }

    for (const [index, block] of trip.blocks.entries()) {
      await db.insert(contentBlocks).values({
        tripId: tripRow.id,
        type: block.type,
        sortOrder: index,
        data: JSON.stringify(block.data)
      }).run()
    }

    // 照片掛上這個行程的所有地點（城市＋國家），以及行程包含的景點。
    // 掛了關聯之後，/destinations/[slug] 與 /spots/[slug] 的相簿會自動出現這些照片，
    // 不需要另外維護一份相簿清單。
    const linkDestinationIds = trip.destinationSlugs
      .map(s => destIdBySlug.get(s))
      .filter((id): id is number => id !== undefined)
    const linkSpotIds = trip.spotSlugs
      .map(s => spotIdBySlug.get(s))
      .filter((id): id is number => id !== undefined)

    async function linkMedia(mediaId: number, withSpots: boolean) {
      for (const destinationId of linkDestinationIds) {
        await db.insert(mediaDestinations).values({ mediaId, destinationId }).run()
      }
      if (withSpots) {
        for (const spotId of linkSpotIds) {
          await db.insert(mediaSpots).values({ mediaId, spotId }).run()
        }
      }
    }

    const coverSeed = trip.slug
    const coverMedia = await db.insert(media).values({
      r2Key: `trips/${trip.slug}/cover.jpg`,
      url: placeholderImage(coverSeed)
    }).returning().get()
    await db.insert(tripImages).values({ tripId: tripRow.id, mediaId: coverMedia.id, isCover: true, sortOrder: 0 }).run()
    await linkMedia(coverMedia.id, true)

    for (let i = 1; i <= 3; i++) {
      const galleryMedia = await db.insert(media).values({
        r2Key: `trips/${trip.slug}/gallery-${i}.jpg`,
        url: placeholderImage(`${coverSeed}-${i}`)
      }).returning().get()
      await db.insert(tripImages).values({ tripId: tripRow.id, mediaId: galleryMedia.id, isCover: false, sortOrder: i }).run()
      // 只有第一張相簿照片一併掛景點，其餘只掛地點，讓兩種情境都有測試資料
      await linkMedia(galleryMedia.id, i === 1)
    }
  }

  for (const snippet of SNIPPETS) {
    await db.insert(contentSnippets).values({
      name: snippet.name,
      type: snippet.type,
      data: JSON.stringify(snippet.data),
      mode: snippet.mode
    }).run()
  }

  const firstTrip = await db.select().from(trips).where(eq(trips.slug, 'tokyo-sakura-5days')).get()
  await db.insert(contactSubmissions).values([
    { name: '陳小姐', phone: '0912-345-678', email: 'chen@example.com', interestedTripId: firstTrip?.id ?? null, message: '請問三月底的東京賞櫻團還有名額嗎？想幫爸媽報名兩位。' },
    { name: '林先生', phone: '0922-111-222', email: null, interestedTripId: null, message: '想詢問是否有規劃沖繩親子行程，預計明年暑假出發。' }
  ]).run()

  // hero 只有一行字（0008 把標題＋副標合併）。品牌名不放這裡 —— 它已經在導覽列
  // logo 與瀏覽器分頁標題上，hero 再講一次只是重複。
  await db.insert(heroContent).values({
    title: '帶你走進每一段值得記住的旅程'
  }).run()

  // hero 的圖來自媒體庫（後台可上傳、可排序）。這裡挑幾張已 seed 的照片掛上去，
  // 首頁才有多張圖可以輪播 —— 只給一張的話輪播的行為根本測不到。
  const heroMedia = await db.select().from(media).limit(6)
  const heroPages: { page: string, mediaIds: number[] }[] = [
    { page: 'home', mediaIds: heroMedia.slice(0, 3).map(m => m.id) },
    { page: 'trips', mediaIds: heroMedia.slice(3, 5).map(m => m.id) },
    { page: 'about', mediaIds: heroMedia.slice(5, 6).map(m => m.id) }
    // contact 刻意留空，用來確認「沒有圖時退回漸層背景」那條路徑不會壞
  ]
  for (const { page, mediaIds } of heroPages) {
    for (const [index, mediaId] of mediaIds.entries()) {
      await db.insert(heroImages).values({ page, mediaId, sortOrder: index }).run()
    }
  }
}
