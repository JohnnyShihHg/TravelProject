#!/usr/bin/env node
// 無穹旅行社網站的 MCP server（stdio）。
//
// 只是一層轉接：所有檢查（資料格式、id 是否存在、HTML 清洗、只能存草稿、防重複匯入）
// 都在網站的 API 裡做，這裡不重複實作。之後要改成 Cloudflare 上的遠端 MCP，
// 工具定義可以原封不動搬過去，只換 transport。
//
// 刻意「沒有」發布、刪除、修改既有行程的工具：AI 只能建草稿，發布一定要人在後台按。
//
// 環境變數：
//   TRAVEL_SITE_URL          網站網址，預設 http://localhost:3000
//   CF_ACCESS_CLIENT_ID      補上 Cloudflare Access 後的 Service Token（本機開發不需要）
//   CF_ACCESS_CLIENT_SECRET

import { readFile, stat } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { extractPdfFile } from './pdf-node.mjs'

// stdio 的 stdout 是 MCP 協定專用，任何套件的 console.log 都改送 stderr，避免弄壞協定
console.log = (...args) => console.error(...args)

const SITE_URL = (process.env.TRAVEL_SITE_URL || 'http://localhost:3000').replace(/\/+$/, '')
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024 // 與 server/utils/media.ts 一致

function authHeaders() {
  const id = process.env.CF_ACCESS_CLIENT_ID
  const secret = process.env.CF_ACCESS_CLIENT_SECRET
  return id && secret ? { 'CF-Access-Client-Id': id, 'CF-Access-Client-Secret': secret } : {}
}

async function api(path, init = {}) {
  const res = await fetch(`${SITE_URL}${path}`, {
    ...init,
    headers: { ...authHeaders(), ...(init.headers || {}) },
    redirect: 'manual' // Cloudflare Access 擋下時會 302 到登入頁，不要跟過去
  })
  if (res.status >= 300 && res.status < 400) {
    throw new Error(`網站要求登入（${res.status}），請確認 CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET 設定正確`)
  }
  const text = await res.text()
  let body
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = text
  }
  return { ok: res.ok, status: res.status, body }
}

const json = data => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] })
const fail = message => ({ content: [{ type: 'text', text: message }], isError: true })
const abs = url => (url && url.startsWith('/') ? `${SITE_URL}${url}` : url)

const INSTRUCTIONS = `
這個 MCP 讓你把旅行社的行程 PDF 建成「無穹旅行社」網站上的行程草稿。

標準流程：
1. 取得 PDF 內容（依閱讀順序排好的文字段落與圖片，圖片已上傳到網站圖片庫）：
   - 使用者給了匯入代碼（格式 PDF-XXXXXX）→ 呼叫 get_import。
   - 使用者給了本機 PDF 檔案路徑 → 呼叫 ingest_pdf，它會在本機拆解、上傳，並回傳同樣格式的內容。
   頁首頁尾（旅行社名稱、業務聯絡資訊、頁碼）已自動濾掉，列在 removedLines。
2. 呼叫 list_places 取得網站現有的地點、景點、主題標籤。
3. 依內容組出 import_trip 的資料。先用 dryRun: true 檢查，依 errors 修正後再正式送出。
4. 行程建好後呼叫 cleanup_import（帶同一個匯入代碼），刪掉這次上傳但沒用到的圖片，避免圖片庫堆滿用不到的整頁圖。
5. 回報給使用者：後台編輯與預覽連結、新建了哪些地點與景點、清掉幾張沒用到的圖片、warnings。

如果 PDF 是整頁圖片、幾乎沒有文字（例如投影片轉成的 PDF）：
- 能讀到 PDF 檔本身就直接看頁面內容判斷文字，不要只因為沒有文字段落就放棄。
- 整頁投影片圖上已經印了文字，不要整張插進內文或當封面；需要照片時，把投影片裡的實景照片裁出來，用 upload_image（帶 importCode 與 page）上傳後再使用。

內容規則：
- 業務姓名、電話、頁碼、旅行社名稱不要放進行程內文。
- 每一天放進 daily_itinerary 的一個 day：title 用當天路線；html 放當天介紹（<p>、<ul><li>、<strong>）；meals 與 hotel 分開填。
- 圖文順序要跟 PDF 一致：PDF 在某段介紹後面放了圖，就在當天 html 的同一個位置插入 <img src="圖片的 src" alt="圖說">（src 用 get_import 回傳的站內路徑，例如 /media/uploads/xxx.webp）。圖片下方的短句通常是圖說，放進 alt，不要重複寫成段落。
- 航班放 flight 區塊；團費、報名截止、費用包含與不包含放 richtext 區塊；行程總覽與特色放 highlights 區塊。
- 區塊順序：highlights → flight → daily_itinerary → richtext（費用說明）。
- 出團日期放 batches：日期 YYYY-MM-DD；priceFrom 是純數字（例如 39900）；priceInfo 是給人看的文字（報名截止日也寫在這裡）。
- 封面（coverMediaId）挑最能代表行程的風景照；已經插在內文的圖不要再放進 galleryMediaIds。地圖、名片、純文字圖不要用。

地點與景點：
- 行程所在的國家與城市，網站沒有就放進 newDestinations 建立（slug 用英文，例如 vietnam、danang；城市的 parent 指向國家）。trip.destinationIds 第一個放主要城市。
  destinationIds 只放城市，不要同時放城市所屬的國家（麵包屑會自動帶出國家）；只有行程沒有對應的城市時才放國家。
- 從每日行程判斷主要景點（有獨立介紹段落的才算，餐廳、飯店、購物中心不算），網站沒有就放進 newSpots：
  description 用 PDF 的介紹文字改寫成 2～4 句；PDF 裡有這個景點的照片才填 coverMediaId，沒有就不要填，也不要拿不相干的圖充數。
  已存在的景點也可以放進 newSpots（同名或同 slug 會自動沿用），用來補上照片。
- 用 ref（自訂字串）在 trip.destinationIds、trip.spotIds、newSpots[].destination、spotCard.spotId 參照新建的地點景點；既有的直接用數字 id。
- 可以在 daily_itinerary 的天與天之間插入 spotCard（景點小卡），但同一個景點不要同時插圖又放小卡。
- 匯入的行程一律是草稿，你無法發布，也不要告訴使用者「已上線」。地點與景點會直接建立並公開，請提醒使用者到後台確認介紹文字。
`.trim()

const server = new McpServer(
  { name: 'wuqiong-travel', version: '0.1.0' },
  { instructions: INSTRUCTIONS }
)

server.registerTool('list_places', {
  title: '列出地點、景點與主題標籤',
  description: '取得網站現有的地點（國家／城市）、景點與主題標籤。建立行程時只能使用這裡的 id 與名稱。',
  inputSchema: {}
}, async () => {
  const [d, s, t] = await Promise.all([
    api('/api/admin/destinations'),
    api('/api/admin/spots'),
    api('/api/admin/tags')
  ])
  if (!d.ok || !s.ok || !t.ok) return fail(`讀取失敗：${JSON.stringify([d.status, s.status, t.status])}`)
  const byId = new Map(d.body.map(x => [x.id, x]))
  return json({
    destinations: d.body.map(x => ({
      id: x.id, name: x.name, type: x.type, parent: x.parentId ? byId.get(x.parentId)?.name ?? null : null
    })),
    spots: s.body.map(x => ({ id: x.id, name: x.name, destination: x.destinationName })),
    tagNames: t.body.map(x => x.name)
  })
})

/** 匯入作業 → 給 AI 看的格式：依頁、依順序的文字與圖片 */
async function loadImport(code) {
  const r = await api(`/api/admin/imports/${encodeURIComponent(code.trim().toUpperCase())}`)
  if (!r.ok) return { error: r.body?.statusMessage || `找不到匯入代碼 ${code}` }
  const d = r.body
  return {
    code: d.code,
    sourceName: d.sourceName,
    existingTrip: d.trip ? { ...d.trip, editUrl: `${SITE_URL}/admin/trips/${d.trip.id}` } : null,
    removedLines: d.content?.removedLines ?? [],
    pages: d.content?.pages ?? null,
    // 沒有拆解內容的舊匯入作業（只有圖片）：AI 需要另外讀 PDF 本身
    images: d.images.map(i => ({ mediaId: i.mediaId, page: i.page, src: i.url })),
    note: d.content ? undefined : '這個匯入作業沒有文字內容，請向使用者索取 PDF 本身'
  }
}

server.registerTool('get_import', {
  title: '讀取 PDF 匯入內容',
  description: '用匯入代碼（PDF-XXXXXX）取得 PDF 依閱讀順序拆出的文字段落與圖片。圖片已在網站圖片庫，回傳 mediaId 與站內路徑 src（插入內文時直接用 src）。若已經建過行程也會一併回傳。',
  inputSchema: { code: z.string().describe('匯入代碼，例如 PDF-MQET62') }
}, async ({ code }) => {
  const result = await loadImport(code)
  return result.error ? fail(result.error) : json(result)
})

server.registerTool('ingest_pdf', {
  title: '匯入本機 PDF',
  description: '（本機專用）讀取使用者電腦上的 PDF 檔，依閱讀順序拆出文字與圖片，把圖片上傳到網站圖片庫，建立匯入作業。回傳匯入代碼與內容，格式同 get_import。同一份 PDF 再匯入會沿用原本的作業，不會重複上傳。',
  inputSchema: { path: z.string().describe('PDF 檔在使用者電腦上的絕對路徑') }
}, async ({ path }) => {
  const info = await stat(path).catch(() => null)
  if (!info?.isFile()) return fail(`找不到檔案：${path}`)

  let layout
  try {
    layout = await extractPdfFile(path)
  } catch (e) {
    return fail(`無法解析 PDF：${e.message}`)
  }

  const job = await api('/api/admin/imports', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sourceName: basename(path), sourceHash: layout.sourceHash })
  })
  if (!job.ok) return fail(job.body?.statusMessage || `建立匯入作業失敗（${job.status}）`)
  const code = job.body.code
  if (job.body.existing && job.body.content) return json({ reused: true, ...(await loadImport(code)) })

  const mediaIdByRef = new Map()
  const failed = []
  for (const img of layout.images) {
    if (img.bytes.length > MAX_UPLOAD_BYTES) {
      failed.push(img.page)
      continue
    }
    const form = new FormData()
    form.append('file', new Blob([img.bytes], { type: img.mime }), `${code}-p${img.page}-${img.ref + 1}.webp`)
    const up = await api('/api/admin/media', { method: 'POST', body: form })
    if (!up.ok) {
      failed.push(img.page)
      continue
    }
    await api(`/api/admin/imports/${code}/media`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mediaId: up.body.id, page: img.page })
    })
    mediaIdByRef.set(img.ref, up.body.id)
  }

  const content = {
    pageCount: layout.pageCount,
    removedLines: layout.removedLines,
    pages: layout.pages.map(p => ({
      page: p.page,
      items: p.items.flatMap(it => it.type === 'text'
        ? [it]
        : mediaIdByRef.has(it.ref) ? [{ type: 'image', mediaId: mediaIdByRef.get(it.ref) }] : [])
    }))
  }
  const saved = await api(`/api/admin/imports/${code}/content`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content })
  })
  if (!saved.ok) return fail(`圖片已上傳，但儲存內容失敗：${saved.body?.statusMessage}`)

  const result = await loadImport(code)
  if (failed.length) result.uploadFailedPages = failed
  return json(result)
})

server.registerTool('cleanup_import', {
  title: '清除匯入時沒用到的圖片',
  description: '行程建立後呼叫：刪掉這個匯入代碼上傳、但網站上沒有任何地方使用的圖片（行程內文、封面、相簿、景點、地點、首頁圖都算使用中）。行程還沒建立時會被拒絕。可先用 dryRun: true 看會刪哪些。',
  inputSchema: {
    importCode: z.string().describe('匯入代碼，格式 PDF-XXXXXX'),
    dryRun: z.boolean().optional().describe('true 只列出會刪除的圖片，不實際刪除')
  }
}, async ({ importCode, dryRun }) => {
  const r = await api(`/api/admin/imports/${encodeURIComponent(importCode.trim().toUpperCase())}/cleanup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dryRun: !!dryRun })
  })
  if (!r.ok) return fail(r.body?.statusMessage || `清理失敗（${r.status}）`)
  return json({ ...r.body, removed: r.body.removed.map(m => ({ ...m, url: abs(m.url) })) })
})

server.registerTool('upload_image', {
  title: '上傳圖片',
  description: '把本機的一張圖片檔上傳到網站圖片庫，回傳 mediaId。若有匯入代碼，會一併記錄到該匯入作業。單張上限 5MB，格式 JPEG／PNG／WebP／GIF／HEIC。',
  inputSchema: {
    path: z.string().describe('圖片檔的絕對路徑'),
    importCode: z.string().optional().describe('匯入代碼（選填）'),
    page: z.number().int().positive().optional().describe('圖片在 PDF 的第幾頁（選填）')
  }
}, async ({ path, importCode, page }) => {
  const info = await stat(path).catch(() => null)
  if (!info?.isFile()) return fail(`找不到檔案：${path}`)
  if (info.size > MAX_UPLOAD_BYTES) return fail(`檔案 ${(info.size / 1024 / 1024).toFixed(1)}MB，超過 5MB 上限，請先縮圖`)

  const types = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.heic': 'image/heic' }
  const form = new FormData()
  form.append('file', new Blob([await readFile(path)], { type: types[extname(path).toLowerCase()] || 'application/octet-stream' }), basename(path))

  const up = await api('/api/admin/media', { method: 'POST', body: form })
  if (!up.ok) return fail(up.body?.statusMessage || `上傳失敗（${up.status}）`)

  if (importCode) {
    const link = await api(`/api/admin/imports/${encodeURIComponent(importCode.trim().toUpperCase())}/media`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mediaId: up.body.id, page })
    })
    if (!link.ok) return fail(`圖片已上傳（mediaId ${up.body.id}），但記錄到匯入作業失敗：${link.body?.statusMessage}`)
  }
  return json({ mediaId: up.body.id, url: abs(up.body.url) })
})

const meals = z.object({
  breakfast: z.string().optional(),
  lunch: z.string().optional(),
  dinner: z.string().optional()
})

const flightLeg = z.object({
  label: z.string().describe('去程／回程'),
  date: z.string().describe('YYYY-MM-DD'),
  airline: z.string().describe('航空公司與航班，例如「長榮航空 BR383」'),
  fromCode: z.string().optional().describe('IATA 代碼，例如 TPE'),
  fromName: z.string().optional(),
  toCode: z.string().optional(),
  toName: z.string().optional(),
  departTime: z.string().optional().describe('HH:mm'),
  arriveTime: z.string().optional().describe('HH:mm'),
  duration: z.string().optional().describe('例如「2小時55分」')
})

const placeRef = z.union([z.number().int().positive(), z.string().min(1)])
  .describe('既有的用數字 id；這次新建的用 newDestinations／newSpots 裡的 ref')

const block = z.discriminatedUnion('type', [
  z.object({ type: z.literal('highlights'), html: z.string().describe('行程總覽與特色 HTML') }),
  z.object({ type: z.literal('richtext'), html: z.string().describe('一般說明 HTML，例如費用說明') }),
  z.object({ type: z.literal('flight'), legs: z.array(flightLeg).min(1) }),
  z.object({
    type: z.literal('daily_itinerary'),
    items: z.array(z.discriminatedUnion('kind', [
      z.object({
        kind: z.literal('day'),
        day: z.number().int().positive(),
        title: z.string().describe('當天路線，例如「峴港 → 會安古鎮」'),
        html: z.string().describe('當天介紹 HTML，可依 PDF 順序插入 <img src="/media/..." alt="圖說">'),
        meals: meals.optional(),
        hotel: z.string().optional()
      }),
      z.object({
        kind: z.literal('spotCard'),
        spotId: placeRef,
        caption: z.string().optional(),
        imageMediaId: z.number().int().positive().optional()
      })
    ])).min(1)
  })
])

server.registerTool('import_trip', {
  title: '建立行程草稿',
  description: '一次建立完整行程（基本資料、圖片、內容區塊、出團梯次），一律存成草稿。請先用 dryRun: true 檢查，沒有 errors 再正式送出。同一個匯入代碼只能建立一次行程。',
  inputSchema: {
    dryRun: z.boolean().describe('true 只檢查不寫入'),
    importCode: z.string().optional().describe('匯入代碼（有的話一定要帶，用來防止重複建立）'),
    newDestinations: z.array(z.object({
      ref: z.string().describe('自訂參照名稱，例如 vietnam'),
      name: z.string(),
      slug: z.string().describe('英文網址代稱，例如 danang'),
      type: z.enum(['country', 'city']),
      parent: placeRef.optional().describe('城市所屬的國家'),
      description: z.string().optional()
    })).optional().describe('網站還沒有的地點；同名或同 slug 已存在時會沿用'),
    newSpots: z.array(z.object({
      ref: z.string().describe('自訂參照名稱，例如 ba-na-hills'),
      name: z.string(),
      slug: z.string().describe('英文網址代稱'),
      destination: placeRef.optional(),
      description: z.string().optional().describe('2～4 句的景點介紹，改寫自 PDF'),
      address: z.string().optional(),
      coverMediaId: z.number().int().positive().optional().describe('PDF 裡有這個景點的照片才填'),
      mediaIds: z.array(z.number().int().positive()).optional().describe('這個景點的其他照片')
    })).optional().describe('網站還沒有的景點；已存在時沿用並補上照片'),
    trip: z.object({
      title: z.string(),
      summary: z.string().describe('一兩句話的行程摘要，會顯示在列表卡片上'),
      days: z.number().int().min(1).max(60),
      slug: z.string().optional().describe('網址代稱，小寫英數與連字號，例如 danang-hoian-5d；省略會自動產生'),
      seoTitle: z.string().optional(),
      seoDescription: z.string().optional(),
      tagNames: z.array(z.string()).optional().describe('只能用 list_places 的 tagNames'),
      destinationIds: z.array(placeRef).optional().describe('第一個是主要地點'),
      spotIds: z.array(placeRef).optional()
    }),
    coverMediaId: z.number().int().positive().optional(),
    galleryMediaIds: z.array(z.number().int().positive()).optional().describe('行程相簿，不含封面與已插在內文的圖'),
    blocks: z.array(block).min(1),
    batches: z.array(z.object({
      departureDate: z.string().describe('YYYY-MM-DD'),
      returnDate: z.string().describe('YYYY-MM-DD'),
      flightInfo: z.string().optional(),
      meetingPoint: z.string().optional(),
      priceInfo: z.string().optional().describe('給人看的價格文字'),
      priceFrom: z.number().int().positive().optional().describe('純數字團費，例如 39900'),
      groupSize: z.number().int().positive().optional().describe('成團人數')
    })).optional()
  }
}, async (input) => {
  const r = await api('/api/admin/trips/import', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input)
  })
  if (r.status === 409) return fail(r.body?.statusMessage || '這份 PDF 已經建立過行程')
  if (r.status === 422) return json({ ok: false, ...r.body?.data, message: r.body?.statusMessage })
  if (!r.ok) return fail(r.body?.statusMessage || `匯入失敗（${r.status}）`)
  if (r.body.dryRun) return json(r.body)
  return json({
    ...r.body,
    editUrl: abs(r.body.editUrl),
    previewUrl: abs(r.body.previewUrl),
    note: '行程已建立為草稿，請使用者到後台檢查後自行發布；新建的地點與景點已公開，請提醒使用者確認介紹文字。接著呼叫 cleanup_import 清掉沒用到的圖片'
  })
})

server.registerPrompt('import_trip_from_pdf', {
  title: '從 PDF 匯入行程',
  description: '把行程 PDF 建成網站行程草稿的標準步驟',
  argsSchema: {
    importCode: z.string().optional().describe('後台「匯入 PDF」產生的代碼'),
    pdfPath: z.string().optional().describe('本機 PDF 檔路徑（沒有匯入代碼時）')
  }
}, ({ importCode, pdfPath }) => ({
  messages: [{
    role: 'user',
    content: {
      type: 'text',
      text: `${INSTRUCTIONS}\n\n請依照上面的流程建立行程草稿。${importCode ? `匯入代碼：${importCode}` : pdfPath ? `PDF 檔案：${pdfPath}` : '請先問我匯入代碼或 PDF 檔案路徑。'}`
    }
  }]
}))

await server.connect(new StdioServerTransport())
