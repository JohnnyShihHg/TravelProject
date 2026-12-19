import type {
  BlockData,
  ContentBlockType,
  DailyItineraryBlockData,
  DailyItineraryDay,
  DailyItineraryItem,
  FlightBlockData,
  FlightLeg,
  MediaPlaceRef,
  RichTextBlockData,
  SpotCardItem
} from '#shared/types/trip'

export type {
  BlockData,
  ContentBlockType,
  DailyItineraryBlockData,
  DailyItineraryDay,
  DailyItineraryItem,
  FlightBlockData,
  FlightLeg,
  MediaPlaceRef,
  RichTextBlockData,
  SpotCardItem
}

// 首頁 Hero 底部四個入口，選了之後在下方展開對應區塊
export type HeroChoice = 'domestic' | 'overseas' | 'flight' | 'theme'

/** 主題標籤（賞櫻／親子／美食…）。地點與景點各自有獨立的型別。 */
export interface TripTag {
  id: number
  slug: string
  name: string
}

/** 地理實體。country 為頂層，city 的 parentId 指向所屬國家。 */
export interface Destination {
  id: number
  slug: string
  name: string
  type: 'country' | 'city'
  parentId: number | null
  /** 國內線／國外線的唯一來源，只設在 country 上 */
  isDomestic: boolean
  description: string | null
  coverImageUrl: string | null
  rank: number
}

/** 行程掛上的地點，isPrimary 那一筆決定麵包屑路徑 */
export interface TripDestination extends Destination {
  isPrimary: boolean
  /** 所屬國家，city 才有；country 自己為 null */
  parent: { id: number, slug: string, name: string } | null
}

/** 景點實體，介紹與照片跨行程共用 */
export interface Spot {
  id: number
  slug: string
  name: string
  destinationId: number | null
  description: string | null
  address: string | null
  lat: string | null
  lng: string | null
  coverImageUrl: string | null
}

/** /api/destinations?view=popular 與 ?view=all：附已上架的行程數與還沒出發的團數 */
export interface DestinationWithCounts extends Destination {
  tripCount: number
  upcomingCount: number
}

/** 一次修改（後台或 AI），/api/admin/changes 回傳 */
export interface ChangeOperation {
  operationId: string
  source: 'mcp' | 'admin'
  action: string | null
  summary: string[]
  undoable: boolean
  undoneAt: string | null
  undoOf: string | null
  createdAt: string
}

/** 後台目的地清單，比公開版多帶「被誰用到」的數量，刪除前才知道會影響什麼 */
export interface AdminDestination extends Destination {
  coverMediaId: number | null
  tripCount: number
  spotCount: number
  photoCount: number
  childCount: number
}

/** 後台景點清單 */
export interface AdminSpot extends Spot {
  destinationName: string | null
  coverMediaId: number | null
  tripCount: number
  photoCount: number
}

/** 相簿裡的一張照片 */
export interface GalleryPhoto {
  id: number
  url: string
  createdAt: string
}

/** /destinations/[slug] 頁面用 */
export interface DestinationDetail extends Destination {
  parent: { id: number, slug: string, name: string } | null
  /** 底下的城市（只有 country 會有） */
  children: Destination[]
  spots: Spot[]
  trips: TripSummary[]
  /** 掛在這個地點（國家含底下城市）的照片 */
  photos: GalleryPhoto[]
}

/** /spots/[slug] 頁面用 */
export interface SpotDetail extends Spot {
  destination: Destination | null
  /** 景點所屬城市的國家，麵包屑需要 */
  destinationParent: Destination | null
  trips: TripSummary[]
  photos: GalleryPhoto[]
}

/** 麵包屑的一段，最後一段通常不給 to（代表目前頁面） */
export interface Crumb {
  label: string
  to?: string
}

export interface TripBatch {
  id: number
  tripId: number
  departureDate: string
  returnDate: string
  flightInfo: string | null
  meetingPoint: string | null
  /** 給人看的自由文字，例如 "NT$ 42,900 起" */
  priceInfo: string | null
  /** 給機器用的純數字，供 JSON-LD 的 Offer.price 與價格排序使用 */
  priceFrom: number | null
  groupSize: number | null
}

export interface TripImage {
  id: number
  mediaId: number
  isCover: boolean
  sortOrder: number
  url: string
}

/** 後台媒體庫的一張照片，帶上它掛了哪些地點與景點 */
export interface MediaLibraryItem {
  id: number
  r2Key: string
  url: string
  createdAt: string
  destinations: MediaPlaceRef[]
  spots: MediaPlaceRef[]
}

export interface TripSummary {
  id: number
  slug: string
  title: string
  summary: string
  days: number
  status: 'draft' | 'published'
  isFeatured: boolean
  /** 標題旁的狀態標籤，null 代表不顯示 */
  badge: string | null
  rank: number
  /** SEO 覆寫，null 代表前台自動用 title 產生 */
  seoTitle: string | null
  /** SEO 覆寫，null 代表前台自動用 summary 產生 */
  seoDescription: string | null
  createdAt: string
  updatedAt: string
  tags: TripTag[]
  destinations: TripDestination[]
  spots: Spot[]
  batches: TripBatch[]
  images: TripImage[]
  coverImageUrl: string | null
  nextBatch: TripBatch | null
  /** 所有梯次都已出發。仍然公開，但顯示成「已結束」並改成詢問下次出團 */
  isEnded: boolean
  /** destinations 裡 isPrimary 的那一筆，麵包屑用 */
  primaryDestination: TripDestination | null
}

export interface ContentBlock {
  id: number
  tripId: number
  type: ContentBlockType
  sortOrder: number
  data: BlockData
  /** 有值代表內容來自範本（snippet.mode='reference'）。編輯這個區塊等於編輯範本本身，
   *  改一次所有引用這個範本的行程會一起更新，不能只改這個行程自己的版本。 */
  snippetId: number | null
}

export interface ContentSnippet {
  id: number
  name: string
  type: ContentBlockType
  data: BlockData
  /** copy = 插入時複製後各自獨立；reference = 改範本會影響所有引用處 */
  mode: 'copy' | 'reference'
}

export interface TripDetail extends TripSummary {
  blocks: ContentBlock[]
}

export interface CalendarBatch {
  batchId: number
  departureDate: string
  returnDate: string
  priceInfo: string | null
  priceFrom: number | null
  groupSize: number | null
  tripId: number
  tripSlug: string
  tripTitle: string
}

export interface HeroImage {
  id: number
  url: string
}

/** /api/hero?page= 的回傳。title/ogImageUrl 只有首頁有，其他三頁只管圖片 */
export interface HeroContent {
  page: string
  /** hero 上唯一那一行字（0008 把原本的標題＋副標合併成一欄） */
  title: string | null
  /** 首頁手動指定的社群分享圖原始網址（未帶 ?og=）。沒設就是 null，前台會退回第一張 hero 圖 */
  ogImageUrl: string | null
  /** 同一張圖的 media id，後台存回去時要用（前台不需要） */
  ogMediaId: number | null
  images: HeroImage[]
}

/** 後台主題標籤清單 */
export interface AdminTag {
  id: number
  slug: string
  name: string
  tripCount: number
}

/** 後台聯絡表單留言 */
export interface ContactRow {
  id: number
  name: string
  phone: string | null
  email: string | null
  message: string
  isRead: boolean
  createdAt: string
  interestedTripTitle: string | null
}

/** 後台 PDF 匯入列表項目 */
export interface ImportListItem {
  id: number
  code: string
  sourceName: string
  createdBy: string
  createdAt: string
  tripId: number | null
  tripTitle: string | null
  tripStatus: 'draft' | 'published' | null
  imageCount: number
}

/** 後台 PDF 匯入作業詳情 */
export interface ImportDetail {
  existing?: boolean
  code: string
  sourceName: string
  tripId: number | null
  images: { mediaId: number, url: string, page: number | null }[]
  content: { pageCount: number } | null
  trip: { id: number, slug: string, title: string, status: string } | null
}

/** 編輯器插入圖片面板用的精簡媒體項目 */
export interface MediaItem {
  id: number
  url: string
}
