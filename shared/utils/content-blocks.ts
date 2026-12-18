export const CONTENT_BLOCK_TYPES = ['richtext', 'highlights', 'flight', 'daily_itinerary'] as const

export function isContentBlockType(value: string): value is (typeof CONTENT_BLOCK_TYPES)[number] {
  return (CONTENT_BLOCK_TYPES as readonly string[]).includes(value)
}
