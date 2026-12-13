#!/usr/bin/env node
// 無穹旅行社網站的 MCP server（本機版，stdio）。
//
// 工具定義與規則在 ../shared/mcp/tools.js，跟 Cloudflare 上的遠端版（/mcp）共用；
// 這裡只多了兩個要讀使用者電腦上檔案的工具：ingest_pdf、upload_image。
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
import { createSiteTools } from '../shared/mcp/tools.js'

// stdio 的 stdout 是 MCP 協定專用，任何套件的 console.log 都改送 stderr，避免弄壞協定
console.log = (...args) => console.error(...args)

const SITE_URL = (process.env.TRAVEL_SITE_URL || 'http://localhost:3000').replace(/\/+$/, '')
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024 // 與 server/utils/media.ts 一致

function authHeaders() {
  const id = process.env.CF_ACCESS_CLIENT_ID
  const secret = process.env.CF_ACCESS_CLIENT_SECRET
  return id && secret ? { 'CF-Access-Client-Id': id, 'CF-Access-Client-Secret': secret } : {}
}

const tools = createSiteTools({
  z,
  siteUrl: SITE_URL,
  local: true,
  request: (path, init = {}) => fetch(`${SITE_URL}${path}`, {
    ...init,
    headers: { ...authHeaders(), ...(init.headers || {}) },
    redirect: 'manual' // Cloudflare Access 擋下時會 302 到登入頁，不要跟過去
  })
})
const { api, loadImport, json, fail, abs } = tools

const server = new McpServer(
  { name: 'wuqiong-travel', version: '0.2.0' },
  { instructions: tools.instructions }
)
tools.register(server)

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

await server.connect(new StdioServerTransport())
