import { DERIVATIVE_WIDTHS } from './image-sizes.ts'

/** 內文圖片實際顯示的寬度上限，要跟 app/assets/css 裡 .prose img 的 max-width 一致 */
const IMG_SIZES = '(min-width: 640px) 480px, 100vw'

const IMG = '<img\\b[^>]*>'
// 圖片可能直接接在一起（MCP 匯入），也可能各自包在只有圖片的段落裡（編輯器貼上）
const IMG_UNIT = `(?:${IMG}|<p(?:\\s[^>]*)?>\\s*(?:${IMG}\\s*)+</p>)`
const IMG_RUN = new RegExp(`${IMG_UNIT}(?:\\s*${IMG_UNIT})+|<p(?:\\s[^>]*)?>\\s*${IMG}(?:\\s*${IMG})+\\s*</p>`, 'g')

function withSrcset(img: string): string {
  const src = img.match(/\ssrc="(\/media\/[^"?]+)"/)?.[1]
  if (!src || /\ssrcset=/.test(img)) return img
  const srcset = DERIVATIVE_WIDTHS.map(w => `${src}?w=${w} ${w}w`).join(', ')
  return img.replace(/^<img\b/, `<img srcset="${srcset}" sizes="${IMG_SIZES}" loading="lazy" decoding="async"`)
}

/**
 * 前台顯示富文本前的加工（只影響顯示，不寫回資料庫）：
 * - 連續的圖片併成一排，不然兩張飯店照就往下疊掉一整頁
 * - 站內圖片補上 srcset，不用每張都下載原圖，匯出的 PDF 也會小很多
 *
 * 傳進來的必須是 sanitizeRichText 清洗過的 HTML（屬性值裡不會有未跳脫的 >）。
 */
export function prepareRichHtml(html: string | null | undefined): string {
  if (!html) return ''
  return html
    .replace(IMG_RUN, (run) => {
      const images = run.match(new RegExp(IMG, 'g')) ?? []
      // 用 span 而不是 div：圖片有可能在段落裡，<p> 裡放 <div> 會被瀏覽器拆開
      return `<span class="prose-gallery" data-count="${Math.min(images.length, 3)}">${images.join('')}</span>`
    })
    .replace(new RegExp(IMG, 'g'), withSrcset)
}
