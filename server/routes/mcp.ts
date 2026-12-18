// 遠端 MCP（Streamable HTTP）：給網頁版、手機版 AI 用（例如 claude.ai 的自訂連接器）。
//
// 工具定義與本機版（mcp/server.mjs）共用 shared/mcp/tools.js；差別只在這裡沒有
// ingest_pdf、upload_image —— 遠端讀不到使用者電腦上的檔案，PDF 要先在後台
// 「匯入 PDF」頁上傳拿匯入代碼。
//
// 無狀態模式：每個請求建一組新的 server 與 transport，不需要 session，也不用 Durable Objects。
// 工具呼叫網站 API 時直接走 Nitro 的內部 localFetch（不出網路），並把 Cloudflare 的
// binding（D1、R2、Images）一起帶進子請求。
//
// ⚠️ 跟 /admin 一樣目前沒有驗證，知道網址的人都能用。補上 Cloudflare Access 時要一起保護。
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { z } from 'zod'
import { createSiteTools } from '#shared/mcp/tools.js'

export default defineEventHandler(async (event) => {
  const nitro = useNitroApp()
  const siteUrl = getRequestURL(event).origin
  const platform = (event.context as { _platform?: unknown })._platform

  const tools = createSiteTools({
    z,
    siteUrl,
    local: false,
    request: (path: string, init: RequestInit = {}) => nitro.localFetch(path, {
      ...init,
      headers: (init.headers ?? {}) as Record<string, string>,
      // 子請求要拿到同一組 Cloudflare binding，Nitro 會把 _platform 展開回 event.context
      context: platform ? { _platform: platform } : {}
    } as Parameters<typeof nitro.localFetch>[1])
  })

  const server = new McpServer(
    { name: 'wuqiong-travel', version: '0.2.0' },
    { instructions: tools.instructions }
  )
  tools.register(server)

  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true
  })
  await server.connect(transport)
  const response = await transport.handleRequest(toWebRequest(event))
  const headers = new Headers(response.headers)
  headers.set('cache-control', 'no-store')
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  })
})
