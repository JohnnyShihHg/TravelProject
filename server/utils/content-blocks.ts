import type {
  BlockData,
  ContentBlockType,
  DailyItineraryBlockData,
  DailyItineraryDay,
  DailyItineraryItem
} from '#shared/types/trip'

export function defaultBlockData(type: ContentBlockType): BlockData {
  switch (type) {
    case 'richtext':
    case 'highlights':
      return { html: '' }
    case 'flight':
      return { legs: [] }
    case 'daily_itinerary':
      return { items: [] }
  }
}

/**
 * 舊資料只有 `{ days: [...] }`（沒有 kind 判別欄位、沒有 items）。
 * 就地正規化成新的 items 形狀，不用跑 migration 去改 D1 裡的資料——
 * 之後所有後台儲存一律寫 items，舊格式只會出現在還沒被編輯過的舊行程。
 */
function normalizeDailyItineraryData(data: { items?: unknown[], days?: unknown[] }): DailyItineraryBlockData {
  if (Array.isArray(data.items)) return { items: data.items as DailyItineraryItem[] }
  if (Array.isArray(data.days)) {
    return { items: data.days.map(d => ({ kind: 'day' as const, ...(d as Omit<DailyItineraryDay, 'kind'>) })) }
  }
  return { items: [] }
}

export function parseBlockData(raw: string): BlockData {
  const data = JSON.parse(raw)
  if (Array.isArray(data.days) || Array.isArray(data.items)) return normalizeDailyItineraryData(data)
  return data
}
