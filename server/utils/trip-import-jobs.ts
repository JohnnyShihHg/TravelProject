import { eq, asc } from 'drizzle-orm'
import type { DB } from './db'
import { tripImports, tripImportMedia, media, trips } from '../database/schema'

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
