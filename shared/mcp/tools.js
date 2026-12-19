// 無穹旅行社 MCP 的工具定義，本機版（mcp/server.mjs，stdio）與 Cloudflare 上的遠端版
// （server/routes/mcp.ts，網頁版與手機版 AI 用）共用同一份，避免兩邊規則不一致。
//
// 這裡只是一層轉接：所有檢查（資料格式、id 是否存在、HTML 清洗、只能存草稿、防重複匯入）
// 都在網站的 API 裡做。匯入一律存成草稿；上下架、刪除、批次調價要先回傳預覽，
// 使用者同意後帶 confirmed: true 才會執行（見 tools-manage.js）。
//
// 刻意寫成純 JS、不 import 任何套件：zod 由呼叫端傳進來，兩邊各自用自己的 node_modules。

import { createInstructions } from './instructions.js'
import { createSchemas } from './schemas.js'
import { registerImportTools } from './tools-import.js'
import { registerEditTools } from './tools-edit.js'
import { registerManageTools } from './tools-manage.js'
import { registerHistoryTools } from './tools-history.js'

/**
 * @param {object} opts
 * @param {typeof import('zod').z} opts.z
 * @param {(path: string, init?: RequestInit) => Promise<Response>} opts.request 打網站 API（path 以 / 開頭）
 * @param {string} opts.siteUrl 網站網址（產生給人點的連結用）
 * @param {boolean} opts.local true = 本機版（可以讀使用者電腦上的檔案）
 */
export function createSiteTools({ z, request, siteUrl, local }) {
  const abs = url => (url && url.startsWith('/') ? `${siteUrl}${url}` : url)
  const json = data => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] })
  const fail = message => ({ content: [{ type: 'text', text: message }], isError: true })
  const normCode = code => encodeURIComponent(code.trim().toUpperCase())

  /** @param {{ operation: string, action: string }} [change] 這次工具呼叫的識別，網站會記進修改紀錄 */
  async function callApi(path, init = {}, change) {
    const res = await request(path, {
      ...init,
      headers: {
        ...init.headers,
        'x-change-source': 'mcp',
        // 標頭不能放中文，編碼後再送
        ...(change ? { 'x-change-operation': change.operation, 'x-change-action': encodeURIComponent(change.action) } : {})
      }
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

  const api = (path, init) => callApi(path, init)

  const done = (r, extra) => r.ok
    ? json({ ...(typeof r.body === 'object' && r.body ? r.body : {}), ...extra })
    : fail(r.body?.statusMessage || `操作失敗（${r.status}）`)

  const pick = (obj, keys) => Object.fromEntries(keys.filter(k => obj[k] !== undefined).map(k => [k, obj[k]]))
  const tripLinks = id => ({ editUrl: `${siteUrl}/admin/trips/${id}`, previewUrl: `${siteUrl}/admin/trips/${id}/preview` })

  /** 站內圖片 → MCP 圖片內容（讓 AI 看得到圖） */
  async function imageContent(src, width) {
    const res = await request(`${src}${src.includes('?') ? '&' : '?'}w=${width}`)
    if (!res.ok) return null
    const bytes = new Uint8Array(await res.arrayBuffer())
    let binary = ''
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return { type: 'image', data: btoa(binary), mimeType: (res.headers.get('content-type') || 'image/webp').split(';')[0] }
  }

  /** 匯入作業 → 給 AI 看的格式：依頁、依順序的文字與圖片 */
  async function loadImport(code) {
    const r = await api(`/api/admin/imports/${normCode(code)}`)
    if (!r.ok) return { error: r.body?.statusMessage || `找不到匯入代碼 ${code}` }
    const d = r.body
    return {
      code: d.code,
      sourceName: d.sourceName,
      existingTrip: d.trip ? { ...d.trip, editUrl: `${siteUrl}/admin/trips/${d.trip.id}` } : null,
      removedLines: d.content?.removedLines ?? [],
      pages: d.content?.pages ?? null,
      images: d.images.map(i => ({ mediaId: i.mediaId, page: i.page, src: i.url })),
      // 沒有拆解內容的舊匯入作業（只有圖片）：AI 需要另外讀 PDF 本身
      note: d.content ? undefined : '這個匯入作業沒有文字內容，請用 view_page 看圖，或向使用者索取 PDF 本身'
    }
  }

  const instructions = createInstructions({ siteUrl, local })
  const schemas = createSchemas(z)

  /**
   * 建立所有工具。change 是「這一次工具呼叫」的識別：同一次呼叫打的所有 API 都帶同一個 operation，
   * 網站才知道它們屬於同一次修改，可以一起復原。
   */
  function buildTools(change) {
    const tools = new Map()
    const collector = { registerTool: (name, config, handler) => tools.set(name, { config, handler }) }
    const api = (path, init) => callApi(path, init, change)
    const send = (method, path, data) => api(path, {
      method,
      ...(data === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) })
    })
    const postJson = (path, data) => send('POST', path, data)
    const loadTrip = async (tripId) => {
      const r = await api(`/api/admin/trips/${tripId}`)
      return r.ok ? r.body : null
    }

    registerImportTools(collector, {
      z,
      schemas,
      api,
      postJson,
      loadImport,
      imageContent,
      normCode,
      json,
      fail,
      abs
    })

    registerEditTools(collector, {
      z,
      schemas,
      api,
      send,
      done,
      pick,
      loadTrip,
      tripLinks,
      json,
      fail
    })

    registerManageTools(collector, {
      z,
      schemas,
      api,
      send,
      done,
      loadTrip,
      tripLinks,
      imageContent,
      json,
      fail
    })

    registerHistoryTools(collector, { z, api, send, json, fail })
    return tools
  }

  function register(server) {
    for (const [name, { config }] of buildTools()) {
      server.registerTool(name, config, (...args) =>
        buildTools({ operation: crypto.randomUUID(), action: config.title }).get(name).handler(...args))
    }

    server.registerPrompt('import_trip_from_pdf', {
      title: '從 PDF 匯入行程',
      description: '把行程 PDF 建成網站行程草稿的標準步驟',
      argsSchema: {
        importCode: z.string().optional().describe('後台「匯入 PDF」產生的代碼'),
        ...(local ? { pdfPath: z.string().optional().describe('本機 PDF 檔路徑（沒有匯入代碼時）') } : {})
      }
    }, ({ importCode, pdfPath }) => ({
      messages: [{
        role: 'user',
        content: {
          type: 'text',
          text: `${instructions}\n\n請依照上面的流程建立行程草稿。${importCode ? `匯入代碼：${importCode}` : pdfPath ? `PDF 檔案：${pdfPath}` : '請先問我匯入代碼或 PDF 檔案路徑。'}`
        }
      }]
    }))
  }

  return { instructions, register, api, loadImport, json, fail, abs }
}
