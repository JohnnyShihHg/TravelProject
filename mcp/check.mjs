#!/usr/bin/env node
// 安裝後的自我檢查：PDF 拆解套件能不能載入、網站連不連得上。
// 用法：TRAVEL_SITE_URL=https://... node check.mjs
// 全部通過時結束代碼為 0，任何一項失敗為 1。

const SITE_URL = (process.env.TRAVEL_SITE_URL || 'http://localhost:3000').replace(/\/+$/, '')
let failed = false

function report(ok, label, detail = '') {
  if (!ok) failed = true
  console.log(`${ok ? '✅' : '❌'} ${label}${detail ? `：${detail}` : ''}`)
}

const [major, minor] = process.versions.node.split('.').map(Number)
report(major > 22 || (major === 22 && minor >= 13), 'Node.js 版本', `${process.version}（需要 22.13 以上）`)

try {
  await import('./pdf-node.mjs')
  await import('@modelcontextprotocol/sdk/server/mcp.js')
  report(true, 'PDF 拆解與 MCP 套件')
} catch (e) {
  report(false, 'PDF 拆解與 MCP 套件', `${e.message}（請在 mcp 資料夾執行 npm install）`)
}

try {
  const headers = {}
  if (process.env.CF_ACCESS_CLIENT_ID && process.env.CF_ACCESS_CLIENT_SECRET) {
    headers['CF-Access-Client-Id'] = process.env.CF_ACCESS_CLIENT_ID
    headers['CF-Access-Client-Secret'] = process.env.CF_ACCESS_CLIENT_SECRET
  }
  const res = await fetch(`${SITE_URL}/api/admin/destinations`, { headers, redirect: 'manual' })
  if (res.status >= 300 && res.status < 400) {
    report(false, `連線 ${SITE_URL}`, '網站要求登入，請設定 CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET')
  } else if (!res.ok) {
    report(false, `連線 ${SITE_URL}`, `HTTP ${res.status}`)
  } else {
    const list = await res.json()
    report(Array.isArray(list), `連線 ${SITE_URL}`, `網站上有 ${list.length} 個地點`)
  }
} catch (e) {
  report(false, `連線 ${SITE_URL}`, e.message)
}

process.exit(failed ? 1 : 0)
