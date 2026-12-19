import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createSiteTools } from '../shared/mcp/tools.js'

const mcpZod = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'mcp', 'node_modules', 'zod', 'index.js')
const { z } = existsSync(mcpZod) ? await import(pathToFileURL(mcpZod).href) : await import('zod')

const FUTURE = '2099-01-01'

function sampleTrips() {
  return [
    {
      id: 1, title: '越南團', status: 'published', badge: '最後席次', isFeatured: true, rank: 0, days: 5,
      coverImageUrl: '/media/a.webp', destinations: [{ id: 6, name: '峴港' }],
      batches: [
        { id: 11, departureDate: '2020-01-01', returnDate: '2020-01-05', priceFrom: 39900, priceInfo: 'NT$39,900／人' },
        { id: 12, departureDate: FUTURE, returnDate: '2099-01-05', priceFrom: 41900, priceInfo: null }
      ],
      blocks: [
        { id: 101, type: 'richtext', snippetId: null, data: { html: '<p>團費 NT$39,900</p>' } },
        { id: 102, type: 'richtext', snippetId: 7, data: { html: '<p>編號 139,900 不是價格</p>' } }
      ]
    },
    { id: 2, title: '草稿團', status: 'draft', rank: 0, days: 3, destinations: [], batches: [], blocks: [] }
  ]
}

/** 假網站：讀取回傳記憶體裡的資料，寫入只記錄下來 */
function setup({ failPatch } = {}) {
  const trips = sampleTrips()
  const writes = []
  const hero = { title: '原標題', ogMediaId: 5, images: [{ id: 5, url: '/media/5.webp' }, { id: 6, url: '/media/6.webp' }] }
  const snippets = [{ id: 7, name: '費用', type: 'richtext', mode: 'reference', data: { html: '' } }, { id: 8, name: '須知', type: 'richtext', mode: 'copy', data: { html: '' } }]
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status })
  const tools = createSiteTools({
    z,
    siteUrl: 'https://example.test',
    local: false,
    request: async (path, init = {}) => {
      if (init.method && init.method !== 'GET') {
        writes.push({ method: init.method, path, body: init.body ? JSON.parse(init.body) : undefined })
        if (path === failPatch) return reply({ statusMessage: '壞掉了' }, 400)
        const t = trips.find(x => path === `/api/admin/trips/${x.id}`)
        return reply({ ...t, ...(init.body ? JSON.parse(init.body) : {}), ok: true })
      }
      if (path === '/api/admin/trips') return reply(trips)
      if (path.startsWith('/api/hero')) return reply(hero)
      if (path === '/api/admin/snippets') return reply(snippets)
      const t = trips.find(x => path === `/api/admin/trips/${x.id}`)
      return t ? reply(t) : reply({ statusMessage: '找不到' }, 404)
    }
  })
  const registry = new Map()
  tools.register({ registerTool: (name, config, handler) => registry.set(name, { config, handler }), registerPrompt() {} })
  const call = async (name, args = {}) => {
    const { config, handler } = registry.get(name)
    const r = await handler(z.object(config.inputSchema).parse(args))
    const text = r.content[0].text
    return { error: !!r.isError, text, data: r.isError ? null : JSON.parse(text) }
  }
  return { call, writes }
}

describe('MCP 管理工具', () => {
  let call, writes
  beforeEach(() => { ({ call, writes } = setup()) })

  it('set_trip_status previews first and only writes after confirmation', async () => {
    const preview = await call('set_trip_status', { tripId: 2, status: 'published' })
    assert.equal(preview.data.executed, false)
    assert.deepEqual(preview.data.checks, ['沒有封面圖', '沒有出團日期', '沒有每日行程', '沒有設定地點'])
    assert.equal(writes.length, 0)

    const run = await call('set_trip_status', { tripId: 2, status: 'published', confirmed: true })
    assert.equal(run.data.executed, true)
    assert.deepEqual(writes, [{ method: 'PATCH', path: '/api/admin/trips/2', body: { status: 'published' } }])
    assert.equal((await call('set_trip_status', { tripId: 1, status: 'published' })).error, true)
  })

  it('delete_trip refuses published trips and previews drafts', async () => {
    assert.match((await call('delete_trip', { tripId: 1, confirmed: true })).text, /下架/)
    assert.equal((await call('delete_trip', { tripId: 2 })).data.executed, false)
    assert.equal(writes.length, 0)
    await call('delete_trip', { tripId: 2, confirmed: true })
    assert.deepEqual(writes.map(w => [w.method, w.path]), [['DELETE', '/api/admin/trips/2']])
  })

  it('update_batches shows before/after, stale price text, and applies on confirmation', async () => {
    const changes = [{ batchId: 11, priceFrom: 38900 }, { batchId: 12, priceFrom: 40900 }]
    const { data } = await call('update_batches', { changes })
    assert.equal(writes.length, 0)
    assert.equal(data.changes[0].priceFrom, 'NT$ 39,900 → NT$ 38,900')
    assert.match(data.changes[0].reminder, /39,900／人/)
    assert.equal(data.changes[1].reminder, undefined)
    // 139,900 只是剛好包含 39,900，不能誤報
    assert.deepEqual(data.textWithOldPrice.map(t => t.blockIds), [[101]])

    await call('update_batches', { changes, confirmed: true })
    assert.deepEqual(writes.map(w => [w.path, w.body]), [
      ['/api/admin/batches/11', { priceFrom: 38900 }], ['/api/admin/batches/12', { priceFrom: 40900 }]
    ])
  })

  it('update_batches validates everything before writing anything', async () => {
    const bad = [
      [{ batchId: 11, priceFrom: 1 }, { batchId: 99, priceFrom: 1 }],
      [{ batchId: 11, priceFrom: 1 }, { batchId: 11, priceFrom: 2 }],
      [{ batchId: 11, priceFrom: 1 }, { batchId: 12 }],
      [{ batchId: 12, departureDate: '2020-01-01' }],
      [{ batchId: 12, returnDate: '2098-01-01' }]
    ]
    for (const changes of bad) assert.equal((await call('update_batches', { changes, confirmed: true })).error, true)
    assert.equal(writes.length, 0)
  })

  it('update_batches reports what was already changed when one fails midway', async () => {
    const site = setup({ failPatch: '/api/admin/batches/12' })
    const r = await site.call('update_batches', { changes: [{ batchId: 11, priceFrom: 1 }, { batchId: 12, priceFrom: 2 }], confirmed: true })
    assert.equal(r.error, true)
    assert.match(r.text, /#12.*壞掉了.*已經改好的：#11/)
  })

  it('update_hero keeps fields that were not provided', async () => {
    await call('update_hero', { page: 'home', title: '新標題' })
    await call('update_hero', { page: 'home', ogMediaId: null })
    assert.deepEqual(writes.map(w => w.body), [
      { page: 'home', mediaIds: [5, 6], title: '新標題', ogMediaId: 5 },
      { page: 'home', mediaIds: [5, 6], title: '原標題', ogMediaId: null }
    ])
    assert.equal((await call('update_hero', { page: 'about', title: 'x' })).error, true)
  })

  it('protects blocks and snippets that are linked to each other', async () => {
    const block = { type: 'richtext', html: '<p>新</p>' }
    assert.match((await call('update_block', { tripId: 1, blockId: 102, block })).text, /update_snippet/)
    assert.match((await call('delete_snippet', { snippetId: 7 })).text, /越南團/)
    assert.equal(writes.length, 0)

    const updated = await call('update_snippet', { snippetId: 7, block })
    assert.deepEqual(updated.data.alsoUpdatedTrips.map(t => t.id), [1])
    assert.deepEqual(writes[0].body, { data: { html: '<p>新</p>' } })
    assert.equal((await call('delete_snippet', { snippetId: 8 })).error, false)
  })

  it('reorder_blocks requires exactly the blocks of the trip', async () => {
    assert.equal((await call('reorder_blocks', { tripId: 1, blockIds: [101] })).error, true)
    assert.equal((await call('reorder_blocks', { tripId: 1, blockIds: [101, 101] })).error, true)
    assert.equal((await call('reorder_blocks', { tripId: 1, blockIds: [102, 101] })).error, false)
    assert.equal(writes.length, 1)
  })

  it('list_trips exposes badge, featured and departed batches; badge only accepts known values', async () => {
    const [trip] = (await call('list_trips')).data
    assert.equal(trip.badge, '最後席次')
    assert.equal(trip.isFeatured, true)
    assert.deepEqual(trip.batches.map(b => [b.batchId, b.departed]), [[11, true], [12, false]])
    await assert.rejects(call('update_trip', { tripId: 1, badge: '亂寫的' }))
    await call('update_trip', { tripId: 1, badge: null, isFeatured: false })
    assert.deepEqual(writes[0].body, { badge: null, isFeatured: false })
  })

  it('tags every request of one tool call with the same operation, and different calls differently', async () => {
    const seen = []
    const tools = createSiteTools({
      z,
      siteUrl: 'https://example.test',
      local: false,
      request: async (path, init) => {
        seen.push(init.headers)
        return new Response(JSON.stringify(path === '/api/admin/trips' ? sampleTrips() : {}), { status: 200 })
      }
    })
    const registry = new Map()
    tools.register({ registerTool: (name, _config, handler) => registry.set(name, handler), registerPrompt() {} })
    const run = () => registry.get('update_batches')({ changes: [{ batchId: 11, priceFrom: 1 }, { batchId: 12, priceFrom: 2 }], confirmed: true })
    // 同時執行兩次也不能混在一起
    await Promise.all([run(), run()])
    const operations = seen.map(h => h['x-change-operation'])
    assert.equal(seen.length, 6)
    assert.equal(new Set(operations).size, 2)
    for (const op of new Set(operations)) assert.equal(operations.filter(o => o === op).length, 3)
    assert.ok(seen.every(h => h['x-change-source'] === 'mcp' && decodeURIComponent(h['x-change-action']) === '一次修改多個梯次'))
  })

  it('undo_change previews the latest AI change and needs its id to execute', async () => {
    const posts = []
    const operations = [
      { operationId: 'op-admin', source: 'admin', action: null, summary: ['後台改的'], undoable: true, undoneAt: null, undoOf: null, createdAt: '2026-12-19 10:00:00' },
      { operationId: 'op-undone', source: 'mcp', action: 'x', summary: ['已復原的'], undoable: true, undoneAt: 'z', undoOf: null, createdAt: '2026-12-19 09:00:00' },
      { operationId: 'op-ai', source: 'mcp', action: 'x', summary: ['AI 改的'], undoable: true, undoneAt: null, undoOf: null, createdAt: '2026-12-19 18:30:00' }
    ]
    const tools = createSiteTools({
      z,
      siteUrl: 'https://example.test',
      local: false,
      request: async (path, init) => {
        if (init.method !== 'POST') return new Response(JSON.stringify({ operations, nextBefore: null }), { status: 200 })
        posts.push(JSON.parse(init.body))
        return new Response(JSON.stringify({ ok: true, summary: ['AI 改的'], conflicts: [] }), { status: 200 })
      }
    })
    const registry = new Map()
    tools.register({ registerTool: (name, _config, handler) => registry.set(name, handler), registerPrompt() {} })
    const preview = JSON.parse((await registry.get('undo_change')({})).content[0].text)
    assert.equal(preview.operationId, 'op-ai')
    assert.equal(preview.executed, false)
    assert.deepEqual(posts, [{ operationId: 'op-ai', dryRun: true }])
    assert.equal((await registry.get('undo_change')({ confirmed: true })).isError, true)
    await registry.get('undo_change')({ operationId: 'op-ai', confirmed: true })
    assert.deepEqual(posts[1], { operationId: 'op-ai', dryRun: false })
    // 18:30 UTC 是台灣隔天 02:30
    const listed = JSON.parse((await registry.get('list_changes')({})).content[0].text)
    assert.equal(listed.operations[2].time, '2026-12-20 02:30')
  })
})
