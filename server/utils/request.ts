import type { H3Event } from 'h3'

/**
 * 允許的網址代稱（slug）格式：小寫英數與單一連字號分隔（首尾不能是連字號）。
 */
export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/**
 * 讀取並驗證路由參數為正整數（例如 `/api/admin/trips/[id]` 的 `id`）。
 * 非正整數或缺失時丟出 HTTP 400，避免 NaN／非整數直接進入資料庫查詢。
 */
export function requirePositiveIntParam(event: H3Event, name = 'id'): number {
  const raw = getRouterParam(event, name)
  if (!raw || !/^\d+$/.test(raw)) {
    throw createError({ statusCode: 400, statusMessage: `無效的 ${name} 參數` })
  }
  const num = Number(raw)
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw createError({ statusCode: 400, statusMessage: `無效的 ${name} 參數` })
  }
  return num
}

/**
 * 驗證並正規化手動指定的 slug（trim 後不得為空且須符合 SLUG_RE）。
 */
export function assertValidSlug(raw: unknown, label = '網址代稱'): string {
  if (typeof raw !== 'string') {
    throw createError({ statusCode: 400, statusMessage: `${label}格式不正確` })
  }
  const slug = raw.trim()
  if (!slug) {
    throw createError({ statusCode: 400, statusMessage: `${label}不能留空` })
  }
  if (!SLUG_RE.test(slug)) {
    throw createError({ statusCode: 400, statusMessage: `${label}只能用小寫英文、數字與連字號` })
  }
  return slug
}
