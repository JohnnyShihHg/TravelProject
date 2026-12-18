/**
 * PDF 圖片像素轉換、方向偵測與雜湊工具（純 JS，無外部相依，供 browser 與 Node 共用）。
 */

/**
 * @typedef {{ width: number, height: number, kind?: number, data?: Uint8Array | Uint8ClampedArray, bitmap?: unknown }} PdfImageObject
 * @typedef {{ swap: boolean, sx: number, sy: number }} Orientation
 *   swap：寬高互換；sx、sy：畫面上 X、Y 方向是否反向
 */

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
