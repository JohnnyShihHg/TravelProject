/**
 * 在瀏覽器裡把 PDF 拆成「依順序的文字段落＋圖片」（後台「匯入 PDF」用）。
 *
 * 拆解邏輯在 shared/pdf/layout.js，與本機 MCP 的 ingest_pdf 共用；這裡只負責
 * 載入瀏覽器版 pdf.js 與用 canvas 把圖片轉成 webp。
 *
 * 為什麼在瀏覽器做、不丟給伺服器：Worker 讀 multipart 時整包進記憶體，
 * 約 8MB 就會資源超限（見 server/utils/media.ts 的 MAX_UPLOAD_BYTES），
 * 行程 PDF 動輒 5～10MB；而且 PDF 解析很吃 CPU。瀏覽器做完只送縮好的 webp 上去。
 */
import { extractPdfLayout, toRgba, sha256Hex, orientedCanvas } from '#shared/pdf/layout.js'
import { MAX_IMAGE_EDGE } from '#shared/utils/media-constants.js'

export { sha256Hex }

export interface ExtractedImage {
  ref: number
  page: number
  width: number
  height: number
  blob: Blob
  previewUrl: string
}

interface PdfImageObject {
  width: number
  height: number
  kind?: number
  data?: Uint8Array | Uint8ClampedArray
  bitmap?: unknown
}

export async function extractPdf(data: ArrayBuffer, onProgress?: (page: number, total: number) => void) {
  const pdfjs = await import('pdfjs-dist')
  pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default

  const encodeImage = async (img: PdfImageObject, orientation?: Orientation) => {
    const blob = await toWebp(img, pdfjs.ImageKind, orientation)
    return blob ? { bytes: new Uint8Array(await blob.arrayBuffer()), mime: 'image/webp' } : null
  }

  // pdf.js 會把 buffer 轉移給 worker，呼叫端之後還要用原檔，所以給複本
  const layout = await extractPdfLayout(pdfjs, new Uint8Array(data.slice(0)), { encodeImage, onProgress })
  const images: ExtractedImage[] = layout.images.map(({ bytes, mime, ...rest }) => {
    const blob = new Blob([bytes as BlobPart], { type: mime })
    return { ...rest, blob, previewUrl: URL.createObjectURL(blob) }
  })
  return { ...layout, images }
}

type Orientation = Parameters<typeof orientedCanvas>[0]

async function toWebp(img: PdfImageObject, ImageKind: { GRAYSCALE_1BPP: number, RGB_24BPP: number, RGBA_32BPP: number }, orientation?: Orientation) {
  const source = document.createElement('canvas')
  source.width = img.width
  source.height = img.height
  const sctx = source.getContext('2d')
  if (!sctx) return null

  if (img.bitmap) {
    sctx.drawImage(img.bitmap as ImageBitmap, 0, 0)
  } else {
    const rgba = toRgba(img, ImageKind)
    if (!rgba) return null
    sctx.putImageData(new ImageData(rgba, img.width, img.height), 0, 0)
  }

  const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(img.width, img.height))
  const w = Math.round(img.width * scale)
  const h = Math.round(img.height * scale)
  // PDF 把圖旋轉後才放上頁面時，照頁面上的方向輸出（見 orientationFromCtm）
  const o = orientedCanvas(orientation, w, h)
  const out = document.createElement('canvas')
  out.width = o.width
  out.height = o.height
  const octx = out.getContext('2d')
  if (!octx) return null
  octx.setTransform(...(o.matrix as [number, number, number, number, number, number]))
  octx.drawImage(source, 0, 0, w, h)
  return new Promise<Blob | null>(resolve => out.toBlob(resolve, 'image/webp', 0.85))
}
