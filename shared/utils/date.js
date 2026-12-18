/**
 * 台灣時區（UTC+8）日期與 ISO 日期驗證工具（純 JS，無外部相依，供 app/、server/、mcp/ 共用）。
 */

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/**
 * 取得台灣時間（UTC+8）的年、月（1-based）、日與 `YYYY-MM-DD` 字串。
 * 一律使用 `nowMs + 8h` 搭配 `getUTC*()` 讀取，避免 SSR（UTC）與瀏覽器（UTC+8）產生 hydration 不一致。
 *
 * @param {number} [nowMs] 毫秒時間戳，預設 `Date.now()`
 * @returns {{ year: number, month: number, day: number, iso: string }} `month` 為 1-based（1–12）
 */
export function taiwanNowParts(nowMs = Date.now()) {
  const dt = new Date(nowMs + 8 * 3600 * 1000)
  const year = dt.getUTCFullYear()
  const month = dt.getUTCMonth() + 1
  const day = dt.getUTCDate()
  const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  return { year, month, day, iso }
}

/**
 * 取得台灣的今天（`YYYY-MM-DD`，UTC+8）。
 *
 * @param {number} [nowMs] 毫秒時間戳，預設 `Date.now()`
 * @returns {string}
 */
export function todayInTaiwan(nowMs = Date.now()) {
  return taiwanNowParts(nowMs).iso
}

/**
 * 驗證 `YYYY-MM-DD` 格式與真實日曆日期（會拒絕 `2026-02-31`、`2026-13-01` 等無效日期）。
 *
 * @param {unknown} value
 * @returns {value is string}
 */
export function isValidIsoDate(value) {
  if (typeof value !== 'string') return false
  const match = ISO_DATE_RE.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  const dt = new Date(Date.UTC(year, month - 1, day))
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day
}
