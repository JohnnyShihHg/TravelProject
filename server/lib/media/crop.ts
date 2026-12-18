import type { H3Event } from 'h3'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ImagesBinding } from '@cloudflare/workers-types'
import { MAX_IMAGE_EDGE } from '#shared/utils/media-constants.js'
import { isCloudflareWorker } from '../../utils/db'
import { getCloudflareMediaEnv, randomKey, readLocalUpload, resolveLocalUploadPath } from '../../utils/media'

/** 裁切範圍，用 0–1 的比例表示（左上角是 0,0），AI 看圖時不需要知道原圖的像素尺寸 */
export interface CropBox {
  x: number
  y: number
  width: number
  height: number
}

/** 裁出來的圖太小就沒有意義（通常是座標給錯），直接擋掉 */
const MIN_CROP_EDGE = 120

interface LocalCanvasImage {
  width: number
  height: number
}

interface LocalCanvas {
  getContext: (type: '2d') => {
    drawImage: (
      img: LocalCanvasImage,
      sx: number, sy: number, sw: number, sh: number,
      dx: number, dy: number, dw: number, dh: number
    ) => void
  }
  encode: (format: 'webp', quality?: number) => Promise<Uint8Array>
}

interface LocalCanvasModule {
  createCanvas: (width: number, height: number) => LocalCanvas
  loadImage: (data: Buffer) => Promise<LocalCanvasImage>
}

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

async function loadLocalCanvas(): Promise<LocalCanvasModule> {
  // 動態組出模組路徑，避免 Rollup / Nitro 在 build:cloudflare 階段靜態追蹤原生模組
  const pkgName = ['@napi-rs', 'canvas'].join('/')
  try {
    return await import(/* @vite-ignore */ pkgName) as LocalCanvasModule
  } catch {
    const mcpCanvasPath = resolve(process.cwd(), 'mcp', 'node_modules', '@napi-rs', 'canvas', 'index.js')
    if (existsSync(mcpCanvasPath)) {
      return await import(/* @vite-ignore */ pathToFileURL(mcpCanvasPath).href) as LocalCanvasModule
    }
  }
  throw createError({
    statusCode: 501,
    statusMessage: '本機裁切圖片需要 @napi-rs/canvas（請執行 cd mcp && npm install），或於正式環境設定 Cloudflare Images binding'
  })
}

/**
 * 從已存的圖片裁出一塊，存成一張新圖片（原圖不動）。
 *
 * 用途：純圖片的 PDF（每頁是一張投影片）上面已經印了文字，不能整張放進行程；
 * AI 看過整頁後指定照片的位置，由這裡裁出實景照片。
 *
 * Cloudflare 上用 Images binding 的 trim 裁切；本機開發沒有 Images binding，
 * 改用 mcp/ 下的 @napi-rs/canvas（只在本機 Node 用，不會打包進 Worker）。
 */
export async function cropStoredImage(
  event: H3Event,
  sourceKey: string,
  box: CropBox
): Promise<{ key: string, url: string, width: number, height: number }> {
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
        .transform({ width: MAX_IMAGE_EDGE, height: MAX_IMAGE_EDGE, fit: 'scale-down' })
        .output({ format: 'image/webp', quality: 85 })
    ).response()
    const out = await processed.arrayBuffer()
    const key = randomKey('webp')
    await cf.bucket.put(key, out, { httpMetadata: { contentType: 'image/webp' } })
    return { key, url: `/media/${key}`, width: px.width, height: px.height }
  }

  if (isCloudflareWorker()) {
    throw createError({
      statusCode: 501,
      statusMessage: '圖片裁切需要 Cloudflare Images binding 或本機 @napi-rs/canvas（請執行 cd mcp && npm install）'
    })
  }

  const local = await readLocalUpload(sourceKey)
  if (!local) throw createError({ statusCode: 404, statusMessage: '找不到原圖檔案' })
  const { createCanvas, loadImage } = await loadLocalCanvas()
  const img = await loadImage(local.data)
  const px = toPixelBox(box, img.width, img.height)
  const canvas = createCanvas(px.width, px.height)
  canvas.getContext('2d').drawImage(img, px.left, px.top, px.width, px.height, 0, 0, px.width, px.height)
  const out = await canvas.encode('webp', 85)

  const key = randomKey('webp')
  const localPath = resolveLocalUploadPath(key)
  if (!localPath) throw createError({ statusCode: 500, statusMessage: '無效的輸出路徑' })
  mkdirSync(dirname(localPath), { recursive: true })
  writeFileSync(localPath, out)
  return { key, url: `/media/${key}`, width: px.width, height: px.height }
}
