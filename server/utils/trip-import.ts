/**
 * 一次建立完整行程的匯入格式（給 AI／MCP 用）。
 *
 * 為什麼不讓 AI 直接打既有的十幾支後台 API：中途任何一步失敗都會留下半成品草稿，
 * 而且每支 API 各自的檢查不一定擋得住 AI 拼錯的資料。這裡先把整包驗證完、
 * 全部通過才寫入；寫入途中失敗就刪掉這次新建的行程、地點、景點。
 *
 * 行程一律是草稿 —— 發布必須由人在後台按。地點與景點則是直接建立
 * （沒有草稿狀態，建立後前台就看得到），內容有誤由人工到後台修正。
 */

export type {
  PlaceRef,
  NewDestination,
  NewSpot,
  TripImportPayload,
  ImportBlock,
  ImportDailyItem,
  ImportBatch,
  ImportIssue,
  ValidationResult
} from '../lib/trip-import/types'

export { validateTripImport } from '../lib/trip-import/validate'
export { applyTripImport } from '../lib/trip-import/apply'

/** Cloudflare Access 補上後，這個標頭會是登入者 email；Service Token 則沒有 email，記 client id */
export function importActor(headers: { get: (k: string) => string | null | undefined }) {
  return headers.get('cf-access-authenticated-user-email')
    || headers.get('cf-access-client-id')
    || 'local'
}
