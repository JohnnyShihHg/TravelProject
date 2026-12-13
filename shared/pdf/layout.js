/**
 * 把 PDF 拆成「依閱讀順序排好的文字段落與圖片」。
 *
 * 後台「匯入 PDF」頁（瀏覽器）與本機 MCP 的 ingest_pdf（Node）共用這一支，
 * 兩邊拆出來的結果格式完全一樣，AI 拿到的內容不會因為走哪條路而不同。
 *
 * 刻意寫成純 JS、不 import pdf.js：瀏覽器與 Node 要用不同的 pdf.js build，
 * 圖片轉檔也不同（瀏覽器用 canvas、Node 用 @napi-rs/canvas），都由呼叫端注入。
 */

/** 長邊小於這個的圖多半是 logo、icon、分隔線，不是行程照片 */
export const MIN_IMAGE_EDGE = 300

/**
 * @typedef {{ type: 'text', text: string } | { type: 'image', ref: number }} LayoutItem
 * @typedef {{ page: number, items: LayoutItem[] }} LayoutPage
 * @typedef {{ ref: number, page: number, width: number, height: number, bytes: Uint8Array, mime: string }} LayoutImage
 * @typedef {{ width: number, height: number, kind?: number, data?: Uint8Array | Uint8ClampedArray, bitmap?: unknown }} PdfImageObject
 * @typedef {(img: PdfImageObject, orientation?: Orientation) => Promise<{ bytes: Uint8Array, mime: string } | null>} ImageEncoder
 */

/**
 * @param {any} pdfjs pdf.js 模組（瀏覽器版或 legacy Node 版）
 * @param {Uint8Array} data PDF 內容（會被轉移給 pdf.js，呼叫端若還要用請傳複本）
 * @param {{ encodeImage: ImageEncoder, onProgress?: (page: number, total: number) => void }} options
 * @returns {Promise<{ pageCount: number, pages: LayoutPage[], images: LayoutImage[], removedLines: string[] }>}
 */
export async function extractPdfLayout(pdfjs, data, { encodeImage, onProgress }) {
  // verbosity 0：pdf.js 的警告用 console.log 印出，在 MCP（stdio）裡會混進協定的輸出流
  const task = pdfjs.getDocument({ data, isEvalSupported: false, verbosity: 0 })
  const doc = await task.promise

  /** @type {{ page: number, elements: ({ kind: 'line', top: number, bottom: number, text: string } | { kind: 'image', top: number, bottom: number, ref: number })[] }[]} */
  const rawPages = []
  /** @type {LayoutImage[]} */
  const images = []
  /** @type {Map<string, number>} 同一張圖（例如每頁重複的 logo、地圖）只留一份 */
  const refByHash = new Map()

  try {
    for (let p = 1; p <= doc.numPages; p++) {
      onProgress?.(p, doc.numPages)
      const page = await doc.getPage(p)
      const lines = await readLines(page)
      const placed = await readImages(pdfjs, page)

      /** @type {{ kind: 'image', top: number, bottom: number, ref: number }[]} */
      const imageEls = []
      for (const img of placed) {
        if (Math.max(img.obj.width, img.obj.height) < MIN_IMAGE_EDGE) continue
        const encoded = await encodeImage(img.obj, img.orientation)
        if (!encoded) continue
        const hash = await sha256Hex(encoded.bytes)
        let ref = refByHash.get(hash)
        if (ref === undefined) {
          ref = images.length
          refByHash.set(hash, ref)
          const swap = img.orientation.swap
          images.push({ ref, page: p, width: swap ? img.obj.height : img.obj.width, height: swap ? img.obj.width : img.obj.height, ...encoded })
        }
        imageEls.push({ kind: 'image', top: img.top, bottom: img.bottom, ref })
      }

      rawPages.push({ page: p, elements: [...lines, ...imageEls].sort((a, b) => b.top - a.top) })
      page.cleanup()
    }
  } finally {
    await task.destroy()
  }

  const repeated = findRepeatedLines(rawPages)
  const pages = rawPages.map(({ page, elements }) => ({ page, items: toItems(elements, repeated) }))
  return { pageCount: rawPages.length, pages, images, removedLines: [...repeated] }
}

/** 文字片段依基線合併成行（PDF 座標 y 向上，數字大的在上面） */
async function readLines(page) {
  const content = await page.getTextContent()
  /** @type {{ x: number, y: number, h: number, str: string }[]} */
  const parts = []
  for (const item of content.items) {
    if (!('str' in item) || !item.str.trim()) continue
    const [, , , d, e, f] = item.transform
    parts.push({ x: e, y: f, h: item.height || Math.abs(d) || 10, str: item.str })
  }
  parts.sort((a, b) => b.y - a.y || a.x - b.x)

  /** @type {{ kind: 'line', top: number, bottom: number, text: string, y: number, h: number, parts: typeof parts }[]} */
  const lines = []
  for (const part of parts) {
    const last = lines[lines.length - 1]
    if (last && Math.abs(last.y - part.y) < Math.max(2, part.h * 0.4)) {
      last.parts.push(part)
    } else {
      lines.push({ kind: 'line', top: part.y + part.h, bottom: part.y, text: '', y: part.y, h: part.h, parts: [part] })
    }
  }
  for (const line of lines) {
    line.parts.sort((a, b) => a.x - b.x)
    line.text = line.parts.map(p => p.str).join('').replace(/\s+/g, ' ').trim()
  }
  return lines.filter(l => l.text).map(({ kind, top, bottom, text }) => ({ kind, top, bottom, text }))
}

/** 走一遍繪圖指令，追蹤座標轉換矩陣，算出每張圖在頁面上的位置 */
async function readImages(pdfjs, page) {
  const ops = await page.getOperatorList()
  const { OPS } = pdfjs
  /** @type {number[]} */
  let ctm = [1, 0, 0, 1, 0, 0]
  /** @type {number[][]} */
  const stack = []
  /** @type {{ name: string, top: number, bottom: number }[]} */
  const found = []

  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i]
    const args = ops.argsArray[i]
    if (fn === OPS.save) stack.push(ctm)
    else if (fn === OPS.restore) ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0]
    else if (fn === OPS.transform) ctm = multiply(ctm, args)
    else if (fn === OPS.paintImageXObject || fn === OPS.paintImageXObjectRepeat) {
      // 圖片畫在單位正方形上，四個角經過 CTM 轉換後的 y 範圍就是它在頁面上的位置
      const ys = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => ctm[1] * x + ctm[3] * y + ctm[5])
      found.push({ name: args[0], top: Math.max(...ys), bottom: Math.min(...ys), orientation: orientationFromCtm(ctm) })
    }
  }

  const result = []
  for (const f of found) {
    const store = f.name.startsWith('g_') ? page.commonObjs : page.objs
    const obj = await new Promise((resolve) => {
      try {
        store.get(f.name, o => resolve(o ?? null))
      } catch {
        resolve(null)
      }
    })
    if (obj) result.push({ obj, top: f.top, bottom: f.bottom, orientation: f.orientation })
  }
  return result
}

function multiply(m, n) {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5]
  ]
}

/**
 * 頁首頁尾（旅行社名稱、業務姓名電話、頁碼）每頁都會出現，不該被當成行程內容。
 * 數字換成 # 再比對，「Page 1 of 10」與「Page 2 of 10」才會被視為同一行。
 */
function findRepeatedLines(rawPages) {
  if (rawPages.length < 3) return new Set()
  const count = new Map()
  for (const { elements } of rawPages) {
    const seen = new Set(elements.filter(e => e.kind === 'line').map(e => normalize(e.text)))
    for (const t of seen) count.set(t, (count.get(t) ?? 0) + 1)
  }
  const threshold = Math.ceil(rawPages.length * 0.5)
  return new Set([...count].filter(([, c]) => c >= threshold).map(([t]) => t))
}

const normalize = text => text.replace(/\d+/g, '#')

/** 相鄰的文字行合併成段落，遇到圖片或大段空白就斷開 */
function toItems(elements, repeated) {
  /** @type {LayoutItem[]} */
  const items = []
  /** @type {string[]} */
  let buffer = []
  let lastBottom = Infinity
  let lastHeight = 0
  const flush = () => {
    if (buffer.length) items.push({ type: 'text', text: buffer.join('\n') })
    buffer = []
  }
  for (const el of elements) {
    if (el.kind === 'image') {
      flush()
      items.push({ type: 'image', ref: el.ref })
      lastBottom = Infinity
      continue
    }
    if (repeated.has(normalize(el.text))) continue
    const height = el.top - el.bottom
    if (buffer.length && lastBottom - el.top > Math.max(height, lastHeight) * 1.2) flush()
    buffer.push(el.text)
    lastBottom = el.bottom
    lastHeight = height
  }
  flush()
  return items
}

/** @param {Uint8Array} bytes */
export async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('')
}

/**
 * pdf.js 沒給 ImageBitmap 時，原始像素可能是 RGB 或 1-bit 灰階，轉成 canvas 要的 RGBA。
 * @param {PdfImageObject} img
 * @param {{ GRAYSCALE_1BPP: number, RGB_24BPP: number, RGBA_32BPP: number }} ImageKind
 */
export function toRgba(img, ImageKind) {
  const { width, height, data, kind } = img
  if (!data) return null
  const pixels = width * height
  if (kind === ImageKind.RGBA_32BPP) return new Uint8ClampedArray(data)
  const out = new Uint8ClampedArray(pixels * 4)
  if (kind === ImageKind.RGB_24BPP) {
    for (let i = 0, j = 0; i < pixels; i++, j += 3) {
      out[i * 4] = data[j]
      out[i * 4 + 1] = data[j + 1]
      out[i * 4 + 2] = data[j + 2]
      out[i * 4 + 3] = 255
    }
    return out
  }
  if (kind === ImageKind.GRAYSCALE_1BPP) {
    const rowBytes = (width + 7) >> 3
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const v = ((data[y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1) ? 255 : 0
        const k = (y * width + x) * 4
        out[k] = out[k + 1] = out[k + 2] = v
        out[k + 3] = 255
      }
    }
    return out
  }
  return null
}

/**
 * PDF 可以把圖片旋轉或翻轉後再畫上頁面（排版軟體常把直式原圖轉 90 度放），
 * 但圖片物件本身存的是原始方向。只取原始像素的話，PDF 上看起來是正的圖會變成橫躺。
 *
 * 這裡從 CTM 判斷圖片在頁面上的方向，只認 90 度的倍數與翻轉（斜放的圖當作正的）。
 * 圖片的第 u 欄、第 v 列（0–1，v 由上往下）畫在單位正方形的 (u, 1-v)，
 * 再換成螢幕座標（y 向下）後：X = a·u − c·v、Y = −b·u + d·v。
 *
 * @param {number[]} ctm
 * @returns {Orientation}
 */
export function orientationFromCtm([a, b, c, d]) {
  const sign = n => (n < 0 ? -1 : 1)
  if (Math.abs(a) + Math.abs(d) >= Math.abs(b) + Math.abs(c)) {
    return { swap: false, sx: sign(a), sy: sign(d) }
  }
  // 寬高互換：圖片的橫軸變成畫面的縱軸
  return { swap: true, sx: sign(-c), sy: sign(-b) }
}

/**
 * @typedef {{ swap: boolean, sx: number, sy: number }} Orientation
 *   swap：寬高互換；sx、sy：畫面上 X、Y 方向是否反向
 */

/**
 * 依方向算出輸出尺寸與 canvas 的 setTransform 參數。
 * 用法：輸出 canvas 設成 { width, height }，ctx.setTransform(...matrix)，
 * 再 ctx.drawImage(source, 0, 0, w, h)（w、h 是縮放後、旋轉前的寬高）。
 *
 * @param {Orientation | undefined} o
 * @param {number} w
 * @param {number} h
 */
export function orientedCanvas(o, w, h) {
  if (!o || (!o.swap && o.sx === 1 && o.sy === 1)) return { width: w, height: h, matrix: [1, 0, 0, 1, 0, 0] }
  if (!o.swap) {
    return { width: w, height: h, matrix: [o.sx, 0, 0, o.sy, o.sx < 0 ? w : 0, o.sy < 0 ? h : 0] }
  }
  // 原圖 (x, y) → 畫面 X 由 y 決定、Y 由 x 決定
  return { width: h, height: w, matrix: [0, o.sy, o.sx, 0, o.sx < 0 ? h : 0, o.sy < 0 ? w : 0] }
}
