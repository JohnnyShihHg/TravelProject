import type { FlightLeg } from '#shared/types/trip'

/** 既有地點／景點用數字 id；這次要新建的用 newDestinations / newSpots 裡的 ref 字串 */
export type PlaceRef = number | string

export interface NewDestination {
  ref: string
  name: string
  /** 英文網址代稱，例如 vietnam、danang */
  slug: string
  type: 'country' | 'city'
  /** 城市所屬的國家 */
  parent?: PlaceRef
  description?: string
}

export interface NewSpot {
  ref: string
  name: string
  slug: string
  destination?: PlaceRef
  description?: string
  address?: string
  /** 只有 PDF 裡確實有這個景點的照片才填，沒有就留空 */
  coverMediaId?: number
  /** 這個景點的其他照片，會掛到景點相簿，之後其他行程也能重複使用 */
  mediaIds?: number[]
}

export interface TripImportPayload {
  /** 後台「匯入 PDF」或 MCP ingest_pdf 產生的代碼；有給就會記錄關聯並擋重複匯入 */
  importCode?: string
  /** 網站還沒有的地點。同名或同代稱的地點已存在時會直接沿用，不會重複建立 */
  newDestinations?: NewDestination[]
  /** 網站還沒有的景點。已存在時沿用，並補上照片（封面只在原本沒有時才設定） */
  newSpots?: NewSpot[]
  trip: {
    title: string
    summary: string
    days: number
    slug?: string
    seoTitle?: string
    seoDescription?: string
    /** 只會套用已存在的主題標籤，不存在的會列在 warnings */
    tagNames?: string[]
    /** 第一個是主要地點（決定麵包屑） */
    destinationIds?: PlaceRef[]
    spotIds?: PlaceRef[]
  }
  coverMediaId?: number
  /** 行程相簿（不含封面、不含已經插在內文裡的圖） */
  galleryMediaIds?: number[]
  blocks: ImportBlock[]
  batches?: ImportBatch[]
}

export type ImportBlock =
  | { type: 'richtext' | 'highlights', html: string }
  | { type: 'flight', legs: FlightLeg[] }
  | { type: 'daily_itinerary', items: ImportDailyItem[] }

export type ImportDailyItem =
  | { kind: 'day', day: number, title: string, html: string, spotIds?: PlaceRef[], meals?: Partial<Record<'breakfast' | 'lunch' | 'dinner', string>>, hotel?: string }
  | { kind: 'spotCard', spotId: PlaceRef, caption?: string, imageMediaId?: number }

export interface ImportBatch {
  departureDate: string
  returnDate: string
  flightInfo?: string
  meetingPoint?: string
  priceInfo?: string
  priceFrom?: number
  groupSize?: number
}

export interface ImportIssue {
  path: string
  message: string
}

export interface ValidationResult {
  errors: ImportIssue[]
  warnings: ImportIssue[]
}

export const FLIGHT_LEG_FIELDS = ['label', 'date', 'airline', 'fromCode', 'fromName', 'toCode', 'toName', 'departTime', 'arriveTime', 'duration'] as const

export const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
export const isStr = (v: unknown): v is string => typeof v === 'string'
export const isNonEmpty = (v: unknown): v is string => isStr(v) && !!v.trim()
export const isPosInt = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0
export const isPlaceRef = (v: unknown): v is PlaceRef => isPosInt(v) || isNonEmpty(v)

/** 站內圖片網址：把 AI 可能帶上的 http://localhost:3000/media/... 轉回站內相對路徑，換網域才不會壞圖 */
export function relativizeMediaUrls(html: string) {
  return html.replace(/(src=["'])https?:\/\/[^/"']+(\/media\/)/g, '$1$2')
}

/** 內文 <img> 用到的站內圖片網址 */
export function inlineMediaUrls(html: string) {
  return [...relativizeMediaUrls(html).matchAll(/<img[^>]+src=["'](\/media\/[^"'?#]+)/g)].map(m => m[1]!)
}

export function blockHtmls(blocks: unknown[]): string[] {
  const out: string[] = []
  for (const b of blocks) {
    if (!isObj(b)) continue
    if (isStr(b.html)) out.push(b.html)
    if (Array.isArray(b.items)) for (const it of b.items) if (isObj(it) && isStr(it.html)) out.push(it.html)
  }
  return out
}
