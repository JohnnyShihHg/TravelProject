import type { H3Event } from 'h3'
import { mkdirSync, writeFileSync, readFileSync, existsSync, unlinkSync } from 'node:fs'
import { join, dirname } from 'node:path'
import type { R2Bucket, ImagesBinding } from '@cloudflare/workers-types'
import { DERIVATIVE_WIDTHS, OG_IMAGE_HEIGHT, OG_IMAGE_WIDTH, type DerivativeWidth } from '#shared/utils/image-sizes'

interface CloudflareMediaEnv {
  bucket: R2Bucket
  images: ImagesBinding
}

export function getCloudflareMediaEnv(event: H3Event): CloudflareMediaEnv | null {
  const env = (event as unknown as { context?: { cloudflare?: { env?: { MEDIA?: R2Bucket, IMAGES?: ImagesBinding } } } })?.context?.cloudflare?.env
  if (env?.MEDIA && env?.IMAGES) return { bucket: env.MEDIA, images: env.IMAGES }
  return null
}

const LOCAL_UPLOAD_DIR = '.data'

function randomKey(ext: string) {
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
 * 單張圖片上限。
 *
 * 這個數字不是憑感覺訂的：Worker 讀取 multipart 請求時會把整個內容載進記憶體，
 * 實測 5MB 可以正常處理、8MB 就會觸發資源超限（Cloudflare 錯誤 1102）。
 * 訂在 5MB 是留在確定安全的一側。
 *
 * 正常情況不會碰到這個上限 —— 前台上傳前會先在瀏覽器把圖縮到 1600px
 * （app/utils/image-upload.ts），縮完通常只有數百 KB。這個上限是給
 * 「瀏覽器縮圖失敗而原樣送出」或直接打 API 的情況兜底用的。
 */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024

/**
 * 用檔案開頭的識別位元組判斷真正的格式。
 *
 * multipart 的 Content-Type 是呼叫端自己填的，改成 image/png 送任何東西都會通過，
 * 所以不能只看它。這裡比對實際內容，非圖片一律擋掉。
 */
export function sniffImageType(buffer: Buffer): string | null {
  if (buffer.length < 12) return null
  // JPEG: FF D8 FF
  if (buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF) return 'image/jpeg'
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))) return 'image/png'
  // GIF: GIF87a / GIF89a
  if (buffer.subarray(0, 6).toString('latin1').match(/^GIF8[79]a$/)) return 'image/gif'
  // WEBP: RIFF....WEBP
  if (buffer.subarray(0, 4).toString('latin1') === 'RIFF' && buffer.subarray(8, 12).toString('latin1') === 'WEBP') {
    return 'image/webp'
  }
  // HEIC/HEIF：iPhone 相機的預設格式（ISOBMFF 容器，跟 mp4 是同一種外殼）。
  // 結構是 [box size:4][box type:4]'ftyp'[major brand:4]...，brand 是
  // heic/heix/heim/heis（HEIC 影像）或 mif1/msf1（帶 heic compatible brand 的變體）。
  // 瀏覽器無法解碼 HEIC（Chrome 完全不支援），所以這裡放行完全是為了交給
  // Cloudflare Images 處理——它的 transform pipeline 原生支援 HEIC 當輸入格式。
  if (buffer.length >= 12 && buffer.subarray(4, 8).toString('latin1') === 'ftyp') {
    const brand = buffer.subarray(8, 12).toString('latin1')
    if (['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1'].includes(brand)) {
      return 'image/heic'
    }
  }
  return null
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
    // width 只限制寬度，直式照片的長邊是高度，完全不受限——實測直式照片因此留到
    // 1600x2400（3.84MP），是橫式照片（1600x1067，1.71MP）的 2 倍以上，檔案也重得多。
    // 加上 height + fit:'scale-down' 改成「縮進 1600x1600 的框內、只縮不放大」，
    // 這樣不管照片是橫式、直式還是方形，長邊都會被限制到 1600px。
    const processed = (
      await cf.images.input(inputStream)
        .transform({ width: 1600, height: 1600, fit: 'scale-down' })
        .output({ format: 'image/webp', quality: 75 })
    ).response()

    // 先讀成 ArrayBuffer 再交給 R2，不要直接傳 processed.body：
    // R2 的 put() 要求串流必須有已知長度，而 Images 輸出的串流沒有 Content-Length。
    // 正式環境剛好可以運作，但本機 wrangler dev 的模擬會直接丟
    // 「Provided readable stream must have a known length」——
    // 等於上傳功能在本機完全無法測試，也代表正式環境是依賴一個沒寫明的行為。
    // 圖片已限制在 5MB 內、且轉檔後通常只有幾百 KB，整個讀進記憶體沒有負擔。
    const processedBytes = await processed.arrayBuffer()
    await cf.bucket.put(key, processedBytes, {
      httpMetadata: { contentType: 'image/webp' }
    })
    return { key, url: `/media/${key}` }
  }

  const key = randomKey(CONTENT_TYPE_EXT[contentType] ?? 'jpg')
  const localPath = join(LOCAL_UPLOAD_DIR, key)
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
 *
 * 為什麼是「懶生成 + 存回 R2」而不是上傳時一次產生所有尺寸：
 * 1. 站上已經有幾十張用舊邏輯上傳的照片，懶生成讓它們也自動受惠，不需要重新上傳或寫回填腳本。
 * 2. 上傳路徑不會變慢 —— 一次請求裡連跑四次 transform 會逼近 Worker 的資源上限。
 * 3. `*.workers.dev` 上 Cache API 是 no-op，不能靠邊緣快取避免重複轉換，
 *    把結果寫回 R2 才能保證每個尺寸只轉一次。
 *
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
        // 只給 width + scale-down：高度依原比例縮，且絕不放大 —— 原圖比要求的還窄時
        // 會原樣輸出，不會硬拉大變模糊。
        .transform({ width, fit: 'scale-down' })
        .output({ format: 'image/webp', quality: 75 })
    ).response()

    // 同 storeUploadedImage：R2 的 put() 要求串流有已知長度，Images 的輸出沒有，
    // 一定要先讀成 ArrayBuffer，否則本機 wrangler dev 會直接丟錯。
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
 *
 * 快取與失敗處理的理由跟 getOrCreateDerivative 完全相同（懶生成、寫回 R2、
 * 失敗回 null 由呼叫端退回原圖），差別只有 transform 的參數：
 *
 * 這裡用 fit: 'cover' 而不是 scale-down —— 分享卡需要的是「剛好 1.91:1」，
 * 不是「不超過某個尺寸」。cover 會填滿整個框並裁掉超出的部分，輸出必定是 1200×630。
 * scale-down 會保持原比例，等於沒解決問題。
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
      // 衍生尺寸的 key 可以直接推導，不需要 list()；漏刪會留下永遠不會再被讀到的孤兒檔案。
      // OG 裁切版也要一起刪 —— 它跟寬度衍生圖放在不同前綴，漏掉不會有任何錯誤訊息。
      await cf.bucket.delete([
        key,
        ...DERIVATIVE_WIDTHS.map(w => derivedKey(key, w)),
        ogDerivedKey(key)
      ])
      return
    }
    const localPath = join(LOCAL_UPLOAD_DIR, key)
    if (existsSync(localPath)) unlinkSync(localPath)
  } catch (err) {
    console.warn(`[media] 刪除檔案失敗，留下孤兒檔案 ${key}:`, err)
  }
}

export async function readLocalUpload(key: string): Promise<{ data: Buffer, contentType: string } | null> {
  const localPath = join(LOCAL_UPLOAD_DIR, key)
  if (!existsSync(localPath)) return null
  const ext = localPath.split('.').pop()?.toLowerCase() ?? ''
  const contentType = EXT_CONTENT_TYPE[ext] ?? 'application/octet-stream'
  return { data: readFileSync(localPath), contentType }
}

/** 裁切範圍，用 0–1 的比例表示（左上角是 0,0），AI 看圖時不需要知道原圖的像素尺寸 */
export interface CropBox {
  x: number
  y: number
  width: number
  height: number
}

/** 裁出來的圖太小就沒有意義（通常是座標給錯），直接擋掉 */
const MIN_CROP_EDGE = 120

/** 比例 → 像素，並確保範圍落在圖內 */
function toPixelBox(box: CropBox, imgW: number, imgH: number) {
  const left = Math.max(0, Math.round(box.x * imgW))
  const top = Math.max(0, Math.round(box.y * imgH))
  const width = Math.min(imgW - left, Math.round(box.width * imgW))
  const height = Math.min(imgH - top, Math.round(box.height * imgH))
  if (width < MIN_CROP_EDGE || height < MIN_CROP_EDGE) {
    throw createError({ statusCode: 400, statusMessage: `裁切範圍太小（${width}×${height}px），請確認座標是 0–1 的比例` })
  }
  return { left, top, width, height }
}

/**
 * 從已存的圖片裁出一塊，存成一張新圖片（原圖不動）。
 *
 * 用途：純圖片的 PDF（每頁是一張投影片）上面已經印了文字，不能整張放進行程；
 * AI 看過整頁後指定照片的位置，由這裡裁出實景照片。
 *
 * Cloudflare 上用 Images binding 的 trim 裁切；本機開發沒有 Images binding，
 * 改用 pdf.js 已經帶進來的 @napi-rs/canvas（只在本機 Node 用，不會打包進 Worker）。
 */
export async function cropStoredImage(event: H3Event, sourceKey: string, box: CropBox): Promise<{ key: string, url: string, width: number, height: number }> {
  const cf = getCloudflareMediaEnv(event)

  if (cf) {
    const original = await cf.bucket.get(sourceKey)
    if (!original) throw createError({ statusCode: 404, statusMessage: '找不到原圖檔案' })
    const bytes = await original.arrayBuffer()
    const stream = () => new Response(bytes).body as unknown as Parameters<ImagesBinding['input']>[0]

    const info = await cf.images.info(stream())
    if (!('width' in info)) throw createError({ statusCode: 400, statusMessage: '這張圖無法裁切' })
    const px = toPixelBox(box, info.width, info.height)

    const processed = (
      await cf.images.input(stream())
        .transform({ trim: px })
        .transform({ width: 1600, height: 1600, fit: 'scale-down' })
        .output({ format: 'image/webp', quality: 85 })
    ).response()
    const out = await processed.arrayBuffer()
    const key = randomKey('webp')
    await cf.bucket.put(key, out, { httpMetadata: { contentType: 'image/webp' } })
    return { key, url: `/media/${key}`, width: px.width, height: px.height }
  }

  const local = await readLocalUpload(sourceKey)
  if (!local) throw createError({ statusCode: 404, statusMessage: '找不到原圖檔案' })
  // 模組名稱放在變數裡，讓打包工具不要試圖把原生模組包進 Worker
  const canvasModule = '@napi-rs/canvas'
  const { createCanvas, loadImage } = await import(/* @vite-ignore */ canvasModule) as typeof import('@napi-rs/canvas')
  const img = await loadImage(local.data)
  const px = toPixelBox(box, img.width, img.height)
  const canvas = createCanvas(px.width, px.height)
  canvas.getContext('2d').drawImage(img, px.left, px.top, px.width, px.height, 0, 0, px.width, px.height)
  const out = await canvas.encode('webp', 85)

  const key = randomKey('webp')
  const localPath = join(LOCAL_UPLOAD_DIR, key)
  mkdirSync(dirname(localPath), { recursive: true })
  writeFileSync(localPath, out)
  return { key, url: `/media/${key}`, width: px.width, height: px.height }
}
