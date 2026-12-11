import { eq, asc, inArray, like } from 'drizzle-orm'
import type { DB } from './db'
import {
  tripImports, tripImportMedia, media, trips, tripImages, destinations, spots,
  mediaDestinations, mediaSpots, heroImages, heroContent, contentBlocks, contentSnippets
} from '../database/schema'

// 去掉 0/O、1/I/L 這些念出來或手抄容易搞混的字 —— 這個代碼要被人複製給 AI
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'

export function newImportCode() {
  let code = ''
  for (let i = 0; i < 6; i++) code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)]
  return `PDF-${code}`
}

export async function findImportByCode(db: DB, code: string) {
  return db.select().from(tripImports).where(eq(tripImports.code, code.trim().toUpperCase())).get()
}

/** 匯入作業的完整內容：圖片（含 PDF 頁碼）與已建立的行程 */
export async function getImportDetail(db: DB, code: string) {
  const job = await findImportByCode(db, code)
  if (!job) return null

  const [images, trip] = await Promise.all([
    db.select({ mediaId: media.id, url: media.url, page: tripImportMedia.page })
      .from(tripImportMedia)
      .innerJoin(media, eq(tripImportMedia.mediaId, media.id))
      .where(eq(tripImportMedia.importId, job.id))
      .orderBy(asc(tripImportMedia.sortOrder))
      .all(),
    job.tripId
      ? db.select({ id: trips.id, slug: trips.slug, title: trips.title, status: trips.status })
          .from(trips).where(eq(trips.id, job.tripId)).get()
      : Promise.resolve(undefined)
  ])

  const srcById = new Map(images.map(i => [i.mediaId, i.url]))
  const { content: rawContent, ...rest } = job
  return { ...rest, content: resolveContent(rawContent, srcById), images, trip: trip ?? null }
}

/** 儲存格式：圖片只存 mediaId（網址可能因換網域而變），讀取時才補上站內相對網址 */
export interface ImportContent {
  pageCount: number
  removedLines: string[]
  pages: { page: number, items: ({ type: 'text', text: string } | { type: 'image', mediaId: number })[] }[]
}

function resolveContent(raw: string | null, srcById: Map<number, string>) {
  if (!raw) return null
  const content = JSON.parse(raw) as ImportContent
  return {
    ...content,
    pages: content.pages.map(p => ({
      ...p,
      items: p.items.map(it => it.type === 'image' ? { ...it, src: srcById.get(it.mediaId) ?? null } : it)
    }))
  }
}

/** 驗證前端／MCP 送來的拆解內容，只收需要的欄位 */
export function parseImportContent(input: unknown): ImportContent | null {
  if (!input || typeof input !== 'object') return null
  const c = input as Record<string, unknown>
  if (!Array.isArray(c.pages)) return null
  const pages: ImportContent['pages'] = []
  for (const p of c.pages as Record<string, unknown>[]) {
    if (!p || !Number.isInteger(p.page) || !Array.isArray(p.items)) return null
    const items: ImportContent['pages'][number]['items'] = []
    for (const it of p.items as Record<string, unknown>[]) {
      if (it?.type === 'text' && typeof it.text === 'string') items.push({ type: 'text', text: it.text })
      else if (it?.type === 'image' && Number.isInteger(it.mediaId)) items.push({ type: 'image', mediaId: it.mediaId as number })
      else return null
    }
    pages.push({ page: p.page as number, items })
  }
  return {
    pageCount: Number.isInteger(c.pageCount) ? c.pageCount as number : pages.length,
    removedLines: Array.isArray(c.removedLines) ? (c.removedLines as unknown[]).filter((x): x is string => typeof x === 'string') : [],
    pages
  }
}

/**
 * 從一批圖片中找出「網站上沒有任何地方在用」的那些。
 * 除了有外鍵的地方（行程相簿、封面、景點／地點相簿、hero），
 * 富文本內文與範本裡的 <img> 只存網址字串，所以用檔名（r2Key）搜尋區塊內容。
 */
export async function findUnusedMedia(db: DB, ids: number[]) {
  if (!ids.length) return []
  const rows = await db.select({ id: media.id, r2Key: media.r2Key, url: media.url })
    .from(media).where(inArray(media.id, ids)).all()

  const used = new Set<number>()
  const fkUsages = await Promise.all([
    db.select({ id: tripImages.mediaId }).from(tripImages).where(inArray(tripImages.mediaId, ids)).all(),
    db.select({ id: destinations.coverMediaId }).from(destinations).where(inArray(destinations.coverMediaId, ids)).all(),
    db.select({ id: spots.coverMediaId }).from(spots).where(inArray(spots.coverMediaId, ids)).all(),
    db.select({ id: mediaDestinations.mediaId }).from(mediaDestinations).where(inArray(mediaDestinations.mediaId, ids)).all(),
    db.select({ id: mediaSpots.mediaId }).from(mediaSpots).where(inArray(mediaSpots.mediaId, ids)).all(),
    db.select({ id: heroImages.mediaId }).from(heroImages).where(inArray(heroImages.mediaId, ids)).all(),
    db.select({ id: heroContent.ogMediaId }).from(heroContent).where(inArray(heroContent.ogMediaId, ids)).all()
  ])
  for (const list of fkUsages) for (const r of list) if (r.id != null) used.add(r.id)

  for (const m of rows) {
    if (used.has(m.id)) continue
    const pattern = `%${m.r2Key}%`
    const [inBlock, inSnippet] = await Promise.all([
      db.select({ id: contentBlocks.id }).from(contentBlocks).where(like(contentBlocks.data, pattern)).get(),
      db.select({ id: contentSnippets.id }).from(contentSnippets).where(like(contentSnippets.data, pattern)).get()
    ])
    if (inBlock || inSnippet) used.add(m.id)
  }
  return rows.filter(m => !used.has(m.id))
}

/** 從拆解內容裡拿掉已刪除的圖片，讓 get_import 不會給出失效的圖 */
export function dropImagesFromContent(raw: string | null, removed: Set<number>) {
  if (!raw) return raw
  const content = JSON.parse(raw) as ImportContent
  content.pages = content.pages.map(p => ({
    ...p,
    items: p.items.filter(it => it.type !== 'image' || !removed.has(it.mediaId))
  }))
  return JSON.stringify(content)
}
