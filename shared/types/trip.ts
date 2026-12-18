export type ContentBlockType = 'richtext' | 'highlights' | 'flight' | 'daily_itinerary'

export interface RichTextBlockData {
  html: string
}

export interface FlightLeg {
  label: string
  date: string
  airline: string
  fromCode: string
  fromName: string
  toCode: string
  toName: string
  departTime: string
  arriveTime: string
  duration: string
}

export interface FlightBlockData {
  legs: FlightLeg[]
}

export interface EnrichedSpotSummary {
  id: number
  slug: string
  name: string
  description: string | null
  coverImageUrl: string | null
}

export interface DailyItineraryDay {
  kind: 'day'
  day: number
  title: string
  html: string
  meals: { breakfast: string, lunch: string, dinner: string }
  hotel: string
  /** 當天依路線順序造訪的景點 id（存在 D1 的 content_blocks.data，免 migration） */
  spotIds?: number[]
  /** 以下只在後端組出 TripDetail 回應時補上，不存進 D1 */
  spots?: EnrichedSpotSummary[]
}

/** 插在天數之間的景點小卡。caption/imageMediaId 沒填就用 spot 自己的介紹／封面圖當預設值 */
export interface SpotCardItem {
  kind: 'spotCard'
  id: string
  spotId: number
  caption?: string
  imageMediaId?: number
  /** 以下只在後端組出 TripDetail 回應時才會補上，不是儲存進 D1 的欄位 */
  spot?: { slug: string, name: string, description: string | null, coverImageUrl: string | null }
  /** imageMediaId 覆寫後解析出來的實際網址；沒有覆寫就是 undefined，前台退回 spot.coverImageUrl */
  imageUrl?: string
}

export type DailyItineraryItem = DailyItineraryDay | SpotCardItem

export interface DailyItineraryBlockData {
  items: DailyItineraryItem[]
}

export type BlockData = RichTextBlockData | FlightBlockData | DailyItineraryBlockData

/** 照片掛到的地點／景點 */
export interface MediaPlaceRef {
  id: number
  slug: string
  name: string
}
