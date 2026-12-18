// 本機（Node）版的 PDF 拆解：pdf.js legacy build + @napi-rs/canvas 轉 webp。
// 拆解邏輯本身在 ../shared/pdf/layout.js，與後台「匯入 PDF」頁共用。
import { readFile } from 'node:fs/promises'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { createCanvas, ImageData } from '@napi-rs/canvas'
import { extractPdfLayout, toRgba, sha256Hex, orientedCanvas } from '../shared/pdf/layout.js'
import { MAX_IMAGE_EDGE } from '../shared/utils/media-constants.js'

async function encodeImage(img, orientation) {
  const rgba = img.data ? toRgba(img, pdfjs.ImageKind) : null
  if (!rgba) return null
  const source = createCanvas(img.width, img.height)
  source.getContext('2d').putImageData(new ImageData(rgba, img.width, img.height), 0, 0)

  const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(img.width, img.height))
  const w = Math.round(img.width * scale)
  const h = Math.round(img.height * scale)
  // PDF 把圖旋轉後才放上頁面時，照頁面上的方向輸出（見 orientationFromCtm）
  const o = orientedCanvas(orientation, w, h)
  const out = createCanvas(o.width, o.height)
  const ctx = out.getContext('2d')
  ctx.setTransform(...o.matrix)
  ctx.drawImage(source, 0, 0, w, h)
  return { bytes: new Uint8Array(await out.encode('webp', 85)), mime: 'image/webp' }
}

export async function extractPdfFile(path) {
  const buf = new Uint8Array(await readFile(path))
  const sourceHash = await sha256Hex(buf)
  const layout = await extractPdfLayout(pdfjs, buf.slice(), { encodeImage })
  return { sourceHash, ...layout }
}
