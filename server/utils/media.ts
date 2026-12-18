import type { H3Event } from 'h3'
import { mkdirSync, writeFileSync, readFileSync, existsSync, unlinkSync, statSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import type { R2Bucket, ImagesBinding } from '@cloudflare/workers-types'
import { DERIVATIVE_WIDTHS, OG_IMAGE_HEIGHT, OG_IMAGE_WIDTH, type DerivativeWidth } from '#shared/utils/image-sizes'
import { MAX_IMAGE_EDGE } from '#shared/utils/media-constants.js'
import { getCloudflareBindings } from './cloudflare'

export { sniffImageType } from '../lib/media/sniff'
export { cropStoredImage, type CropBox } from '../lib/media/crop'

export interface CloudflareMediaEnv {
  bucket: R2Bucket
  images: ImagesBinding
}

export function getCloudflareMediaEnv(event: H3Event): CloudflareMediaEnv | null {
  const env = getCloudflareBindings(event)
  if (env?.MEDIA && env?.IMAGES) return { bucket: env.MEDIA, images: env.IMAGES }
  return null
}

const LOCAL_UPLOAD_DIR = '.data'

export function randomKey(ext: string) {
  return `uploads/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`
}

const CONTENT_TYPE_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/heic': 'heic',
  'image/heif': 'heif'
}

/**
 * 驗證並解析本機上傳路徑：
 * - 擋掉 `..`、反斜線、空字元、前導斜線與 `.sqlite` 檔
 * - 強制目標路徑嚴格落在 `resolve(LOCAL_UPLOAD_DIR, 'uploads')` 之內
 */
export function resolveLocalUploadPath(key: string): string | null {
  if (!key || typeof key !== 'string') return null
  if (key.includes('\0') || key.includes('\\') || key.includes('..') || key.startsWith('/')) return null
  const segments = key.split('/')
  if (segments.some(s => s === '' || s === '.' || s === '..')) return null

  const baseDir = resolve(LOCAL_UPLOAD_DIR)
  const uploadsDir = resolve(baseDir, 'uploads')
  const targetPath = resolve(baseDir, key)
  const rel = relative(uploadsDir, targetPath)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null
  if (targetPath.toLowerCase().endsWith('.sqlite')) return null
  return targetPath
}

// 上傳並壓縮圖片：Cloudflare 環境用 Images binding 縮圖+轉 webp 後存進 R2；
// 本機開發沒有 R2/Images binding 可用，直接把原始檔案存到本機磁碟，不壓縮
// （本機只是給開發者預覽用，真正會被使用者看到的是部署後 R2 版本）。
export async function storeUploadedImage(event: H3Event, fileBuffer: Buffer, contentType: string): Promise<{ key: string, url: string }> {
  const cf = getCloudflareMediaEnv(event)

  if (cf) {
    const key = randomKey('webp')
    // DOM lib's ReadableStream and @cloudflare/workers-types' ReadableStream are structurally
    // incompatible type declarations for the same runtime object; cast to unblock TS here.
    const inputStream = new Response(new Uint8Array(fileBuffer)).body as unknown as Parameters<ImagesBinding['input']>[0]
    // width 只限制寬度，直式照片的長邊是高度，完全不受限；
    // 加上 height + fit:'scale-down' 改成「縮進 MAX_IMAGE_EDGE x MAX_IMAGE_EDGE 的框內、只縮不放大」。
    const processed = (
      await cf.images.input(inputStream)
        .transform({ width: MAX_IMAGE_EDGE, height: MAX_IMAGE_EDGE, fit: 'scale-down' })
        .output({ format: 'image/webp', quality: 75 })
    ).response()

    // 先讀成 ArrayBuffer 再交給 R2，不要直接傳 processed.body：
    // R2 的 put() 要求串流必須有已知長度，而 Images 輸出的串流沒有 Content-Length。
    const processedBytes = await processed.arrayBuffer()
    await cf.bucket.put(key, processedBytes, {
      httpMetadata: { contentType: 'image/webp' }
    })
    return { key, url: `/media/${key}` }
  }

  const key = randomKey(CONTENT_TYPE_EXT[contentType] ?? 'jpg')
  const localPath = resolveLocalUploadPath(key)
  if (!localPath) throw createError({ statusCode: 400, statusMessage: '無效的檔案路徑' })
  mkdirSync(dirname(localPath), { recursive: true })
  writeFileSync(localPath, fileBuffer)
  return { key, url: `/media/${key}` }
}

/** 由原始 key 直接推導，刪除時才不需要對 R2 做 list() */
export function derivedKey(key: string, width: number) {
  return `derived/${width}/${key}`
}

/** OG 裁切版跟寬度衍生圖分開放，刪除時一樣可以直接推導出來 */
export function ogDerivedKey(key: string) {
  return `derived/og/${key}`
}

/**
 * 取得指定寬度的縮圖，沒有就當場轉一張並寫回 R2。
 * 轉換失敗時回傳 null，由呼叫端退回原圖 —— 縮圖是最佳化，不該讓頁面破圖。
 */
export async function getOrCreateDerivative(
  cf: CloudflareMediaEnv,
  key: string,
  width: DerivativeWidth
): Promise<ArrayBuffer | null> {
  const cacheKey = derivedKey(key, width)

  const cached = await cf.bucket.get(cacheKey)
  if (cached) return cached.arrayBuffer()

  const original = await cf.bucket.get(key)
  if (!original) return null

  try {
    const inputStream = original.body as unknown as Parameters<ImagesBinding['input']>[0]
    const processed = (
      await cf.images.input(inputStream)
        .transform({ width, fit: 'scale-down' })
        .output({ format: 'image/webp', quality: 75 })
    ).response()

    const bytes = await processed.arrayBuffer()
    await cf.bucket.put(cacheKey, bytes, {
      httpMetadata: { contentType: 'image/webp' }
    })
    return bytes
  } catch (err) {
    console.warn(`[media] 產生 ${width}px 縮圖失敗，改送原圖 ${key}:`, err)
    return null
  }
}

/**
 * 取得裁成 1200×630 的社群分享圖，沒有就當場裁一張並寫回 R2。
 */
export async function getOrCreateOgDerivative(
  cf: CloudflareMediaEnv,
  key: string
): Promise<ArrayBuffer | null> {
  const cacheKey = ogDerivedKey(key)

  const cached = await cf.bucket.get(cacheKey)
  if (cached) return cached.arrayBuffer()

  const original = await cf.bucket.get(key)
  if (!original) return null

  try {
    const inputStream = original.body as unknown as Parameters<ImagesBinding['input']>[0]
    const processed = (
      await cf.images.input(inputStream)
        .transform({ width: OG_IMAGE_WIDTH, height: OG_IMAGE_HEIGHT, fit: 'cover' })
        .output({ format: 'image/webp', quality: 80 })
    ).response()

    const bytes = await processed.arrayBuffer()
    await cf.bucket.put(cacheKey, bytes, {
      httpMetadata: { contentType: 'image/webp' }
    })
    return bytes
  } catch (err) {
    console.warn(`[media] 產生 OG 分享圖失敗，改送原圖 ${key}:`, err)
    return null
  }
}

const EXT_CONTENT_TYPE: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif'
}

/**
 * 刪掉實際的檔案。刻意做成「盡力而為」：呼叫端已經先刪掉資料庫紀錄，
 * 就算這裡失敗也只是 R2／磁碟上多一個孤兒檔案，不該讓整個刪除動作失敗。
 */
export async function deleteStoredImage(event: H3Event, key: string): Promise<void> {
  const cf = getCloudflareMediaEnv(event)
  try {
    if (cf) {
      await cf.bucket.delete([
        key,
        ...DERIVATIVE_WIDTHS.map(w => derivedKey(key, w)),
        ogDerivedKey(key)
      ])
      return
    }
    const localPath = resolveLocalUploadPath(key)
    if (localPath && existsSync(localPath) && statSync(localPath).isFile()) {
      unlinkSync(localPath)
    }
  } catch (err) {
    console.warn(`[media] 刪除檔案失敗，留下孤兒檔案 ${key}:`, err)
  }
}

export async function readLocalUpload(key: string): Promise<{ data: Buffer, contentType: string } | null> {
  const localPath = resolveLocalUploadPath(key)
  if (!localPath || !existsSync(localPath) || !statSync(localPath).isFile()) return null
  const ext = localPath.split('.').pop()?.toLowerCase() ?? ''
  const contentType = EXT_CONTENT_TYPE[ext] ?? 'application/octet-stream'
  return { data: readFileSync(localPath), contentType }
}
