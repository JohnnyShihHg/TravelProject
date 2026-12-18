/**
 * 圖片上傳與縮圖共用常數（純 JS，無外部相依，供 app/、server/、mcp/ 共用）。
 */

/** 長邊上限（px），與瀏覽器縮圖、PDF 拆解及 Cloudflare Images transform 一致 */
export const MAX_IMAGE_EDGE = 1600

/**
 * 單張圖片上傳上限（bytes）。
 * Worker 讀取 multipart 請求時會把整個內容載進記憶體，實測 5MB 可正常處理、
 * 8MB 會觸發資源超限，因此留於安全側 5MB。
 */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024
