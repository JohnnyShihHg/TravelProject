// 本機（Node）版的 PDF 拆解：pdf.js legacy build + @napi-rs/canvas 轉 webp。
// 拆解邏輯本身在 ../shared/pdf/layout.js，與後台「匯入 PDF」頁共用。
import { readFile } from 'node:fs/promises'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { createCanvas, ImageData } from '@napi-rs/canvas'
import { extractPdfLayout, toRgba, sha256Hex } from '../shared/pdf/layout.js'

const MAX_EDGE = 1600 // 與網站上傳縮圖一致

async function encodeImage(img) {
  const rgba = img.data ? toRgba(img, pdfjs.ImageKind) : null
  if (!rgba) return null
  const source = createCanvas(img.width, img.height)
  source.getContext('2d').putImageData(new ImageData(rgba, img.width, img.height), 0, 0)

  const scale = Math.min(1, MAX_EDGE / Math.max(img.width, img.height))
  const out = createCanvas(Math.round(img.width * scale), Math.round(img.height * scale))
  out.getContext('2d').drawImage(source, 0, 0, out.width, out.height)
  return { bytes: new Uint8Array(await out.encode('webp', 85)), mime: 'image/webp' }
}

export async function extractPdfFile(path) {
  const buf = new Uint8Array(await readFile(path))
  const sourceHash = await sha256Hex(buf)
  const layout = await extractPdfLayout(pdfjs, buf.slice(), { encodeImage })
  return { sourceHash, ...layout }
}
