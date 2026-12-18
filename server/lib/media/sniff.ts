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
