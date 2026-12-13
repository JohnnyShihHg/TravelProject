const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export interface BatchFields {
  departureDate?: string
  returnDate?: string
  flightInfo?: string | null
  meetingPoint?: string | null
  priceInfo?: string | null
  priceFrom?: number | null
  groupSize?: number | null
}

/**
 * 梯次的新增與修改共用的檢查：只取認得的欄位（不能順便改 tripId 之類的欄位），
 * 日期必須是 YYYY-MM-DD，回程不能早於出發。
 * `current` 是修改前的資料，用來檢查只改其中一個日期時的前後順序。
 */
export function pickBatchFields(body: unknown, current?: { departureDate: string, returnDate: string }): BatchFields {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const out: BatchFields = {}

  for (const f of ['departureDate', 'returnDate'] as const) {
    if (b[f] === undefined) continue
    if (typeof b[f] !== 'string' || !DATE_RE.test(b[f])) {
      throw createError({ statusCode: 400, statusMessage: `${f === 'departureDate' ? '出發' : '回程'}日期格式必須是 YYYY-MM-DD` })
    }
    out[f] = b[f]
  }
  for (const f of ['flightInfo', 'meetingPoint', 'priceInfo'] as const) {
    if (b[f] === undefined) continue
    if (b[f] !== null && typeof b[f] !== 'string') throw createError({ statusCode: 400, statusMessage: `${f} 必須是文字` })
    out[f] = (b[f] as string | null)?.trim() || null
  }
  for (const f of ['priceFrom', 'groupSize'] as const) {
    if (b[f] === undefined) continue
    // 後台表單的數字欄位清空後會送空字串，當作沒填
    if (b[f] === '') b[f] = null
    if (b[f] !== null && !(Number.isInteger(b[f]) && (b[f] as number) > 0)) {
      throw createError({ statusCode: 400, statusMessage: `${f} 必須是正整數` })
    }
    out[f] = b[f] as number | null
  }

  const dep = out.departureDate ?? current?.departureDate
  const ret = out.returnDate ?? current?.returnDate
  if (dep && ret && ret < dep) throw createError({ statusCode: 400, statusMessage: '回程日期不能早於出發日期' })
  return out
}
