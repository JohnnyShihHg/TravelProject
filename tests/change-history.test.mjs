import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startSite } from './helpers/http-server.mjs'
import { importServerModule } from './helpers/server-loader.mjs'

const { diffSnapshots, mergeChanges } = await importServerModule('server/lib/changes/diff.ts')
const ADMIN_API = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'server', 'api', 'admin')

describe('修改紀錄：比對與合併', () => {
  const snap = rows => new Map([['batches', new Map(rows.map(r => [String(r.id), r]))]])

  it('stores whole rows for inserts and deletes, only changed columns for updates', () => {
    const changes = diffSnapshots(
      snap([{ id: 1, priceFrom: 1, updatedAt: 'a' }, { id: 2, priceFrom: 2 }, { id: 4, priceFrom: 4, updatedAt: 'a' }]),
      snap([{ id: 1, priceFrom: 9, updatedAt: 'b' }, { id: 3, priceFrom: 3 }, { id: 4, priceFrom: 4, updatedAt: 'b' }])
    )
    assert.deepEqual(changes, [
      { table: 'batches', key: '1', before: { priceFrom: 1 }, after: { priceFrom: 9 } },
      { table: 'batches', key: '2', before: { id: 2, priceFrom: 2 }, after: null },
      { table: 'batches', key: '3', before: null, after: { id: 3, priceFrom: 3 } }
    ])
  })

  it('merges several steps into first → last', () => {
    const c = (before, after) => [{ table: 'batches', key: '1', before, after }]
    assert.deepEqual(mergeChanges([c({ a: 1 }, { a: 2 }), c({ a: 2, b: 1 }, { a: 3, b: 2 })]), c({ a: 1, b: 1 }, { a: 3, b: 2 }))
    assert.deepEqual(mergeChanges([c({ a: 1 }, { a: 2 }), c({ a: 2 }, { a: 1 })]), [])
    assert.deepEqual(mergeChanges([c(null, { id: 1, a: 1 }), c({ a: 1 }, { a: 2 })]), c(null, { id: 1, a: 2 }))
    assert.deepEqual(mergeChanges([c(null, { id: 1 }), c({ id: 1 }, null)]), [])
    assert.deepEqual(mergeChanges([c({ a: 1 }, { a: 2 }), c({ id: 1, a: 2 }, null)]), c({ id: 1, a: 1 }, null))
  })
})

describe('修改紀錄：每支寫入 API 都要有紀錄', () => {
  // 不影響網站內容，或含有客人資料，刻意不記錄
  const EXEMPT = [
    'changes/undo.post.ts', 'contacts/[id].patch.ts', 'contacts/read-all.post.ts', 'imports/index.post.ts',
    'imports/[code]/content.put.ts', 'imports/[code]/media.post.ts', 'media/index.post.ts', 'media/[id]/crop.post.ts'
  ]
  it('uses defineAuditedHandler everywhere else', () => {
    const files = readdirSync(ADMIN_API, { recursive: true }).map(f => String(f).replaceAll('\\', '/'))
      .filter(f => /\.(post|put|patch|delete)\.ts$/.test(f))
    const missing = files.filter(f => !readFileSync(join(ADMIN_API, f), 'utf8').includes('defineAuditedHandler('))
    assert.deepEqual(missing.sort(), EXEMPT.toSorted())
  })
})

describe('修改紀錄：復原（真的網站）', () => {
  let site
  before(async () => { site = await startSite() })
  after(() => site?.stop())

  async function http(method, path, body, headers = {}) {
    const res = await fetch(site.baseUrl + path, {
      method,
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    return { status: res.status, body: await res.json().catch(() => null) }
  }
  const ok = async (...args) => {
    const r = await http(...args)
    assert.equal(r.status, 200, `${args[0]} ${args[1]} → ${r.status} ${JSON.stringify(r.body)}`)
    return r.body
  }
  const latest = async () => (await ok('GET', '/api/admin/changes?limit=1')).operations[0]
  const undo = operationId => http('POST', '/api/admin/changes/undo', { operationId })
  const trip = id => ok('GET', `/api/admin/trips/${id}`)
  const comparable = t => ({ ...t, updatedAt: null })

  it('undoes a multi-field trip edit, and the undo itself can be undone', async () => {
    const original = await trip(1)
    await ok('PATCH', '/api/admin/trips/1', { title: '改過的標題', badge: '熱銷中', spotIds: [], tagNames: [] })
    const edited = await trip(1)
    const op = await latest()
    assert.equal(op.source, 'admin')
    assert.ok(op.summary.some(s => s.includes('改過的標題')))
    assert.ok(op.summary.some(s => s.includes('景點：移除')))

    assert.equal((await undo(op.operationId)).status, 200)
    assert.deepEqual(comparable(await trip(1)), comparable(original))
    assert.equal((await undo(op.operationId)).status, 409)

    const undoOp = await latest()
    assert.equal(undoOp.undoOf, op.operationId)
    assert.equal((await undo(undoOp.operationId)).status, 200)
    assert.deepEqual(comparable(await trip(1)), comparable(edited))
    // 重做之後，原本那次又可以復原
    assert.equal((await undo(op.operationId)).status, 200)
    assert.deepEqual(comparable(await trip(1)), comparable(original))
  })

  it('brings back a deleted trip with its dates, blocks, images and links', async () => {
    const original = await trip(2)
    assert.ok(original.batches.length && original.blocks.length && original.destinations.length && original.images.length)
    await ok('POST', '/api/contact', { name: '測試', phone: '0900', message: 'hi', interestedTripId: 2 })
    await ok('DELETE', '/api/admin/trips/2')
    assert.equal((await http('GET', '/api/admin/trips/2')).status, 404)
    const op = await latest()
    assert.equal(op.summary.length, 1)
    assert.match(op.summary[0], /^刪除行程「/)
    assert.equal((await undo(op.operationId)).status, 200)
    assert.deepEqual(comparable(await trip(2)), comparable(original))
  })

  it('treats requests with the same operation id as one change', async () => {
    const before = (await trip(1)).batches
    const headers = { 'x-change-source': 'mcp', 'x-change-operation': 'group-test-1234', 'x-change-action': encodeURIComponent('一次修改多個梯次') }
    for (const b of before) await ok('PATCH', `/api/admin/batches/${b.id}`, { priceFrom: 12345 }, headers)
    const op = await latest()
    assert.equal(op.operationId, 'group-test-1234')
    assert.equal(op.source, 'mcp')
    assert.equal(op.action, '一次修改多個梯次')
    assert.equal(op.summary.length, before.length)
    assert.equal((await undo('group-test-1234')).status, 200)
    assert.deepEqual((await trip(1)).batches, before)
  })

  it('refuses to overwrite later edits, but unrelated fields do not block each other', async () => {
    await ok('PATCH', '/api/admin/trips/3', { title: '第一次改' })
    const first = await latest()
    await ok('PATCH', '/api/admin/trips/3', { badge: '已成團' })
    assert.equal((await ok('POST', '/api/admin/changes/undo', { operationId: first.operationId, dryRun: true })).ok, true)

    await ok('PATCH', '/api/admin/trips/3', { title: '第二次改' })
    const blocked = await undo(first.operationId)
    assert.equal(blocked.status, 409)
    assert.match(blocked.body.statusMessage, /之後又被修改過/)
    assert.equal((await trip(3)).title, '第二次改')

    assert.equal((await undo((await latest()).operationId)).status, 200)
    assert.equal((await undo(first.operationId)).status, 200)
    const t = await trip(3)
    assert.notEqual(t.title, '第一次改')
    assert.equal(t.badge, '已成團')
  })

  it('does not delete a created spot that something else started using', async () => {
    const spot = await ok('POST', '/api/admin/spots', { name: '測試景點', slug: 'undo-spot', destinationId: (await ok('GET', '/api/destinations'))[0].id })
    const created = await latest()
    const block = (await trip(1)).blocks.find(b => b.type === 'daily_itinerary')
    const items = block.data.items.map((i, n) => (n === 0 ? { ...i, spots: undefined, spotIds: [spot.id] } : i))
    await ok('PATCH', `/api/admin/blocks/${block.id}`, { data: { items } })
    const blocked = await undo(created.operationId)
    assert.equal(blocked.status, 409)
    assert.match(blocked.body.statusMessage, /使用/)

    assert.equal((await undo((await latest()).operationId)).status, 200)
    assert.equal((await undo(created.operationId)).status, 200)
    assert.ok(!(await ok('GET', '/api/admin/spots')).some(s => s.id === spot.id))
  })

  it('undoes a whole import: trip, new destination and new spots', async () => {
    const counts = async () => Promise.all(['trips', 'spots', 'destinations'].map(async p => (await ok('GET', `/api/admin/${p}`)).length))
    const before = await counts()
    const payload = {
      newDestinations: [{ ref: 'x', name: '測試國', slug: 'undo-land', type: 'country' }, { ref: 'y', name: '測試城', slug: 'undo-city', type: 'city', parent: 'x' }],
      newSpots: [{ ref: 's', name: '匯入景點', slug: 'undo-imported', destination: 'y', description: '介紹' }],
      trip: { title: '匯入測試', summary: '摘要', days: 1, destinationIds: ['y'] },
      blocks: [{ type: 'daily_itinerary', items: [{ kind: 'day', day: 1, title: 'D1', html: '', spotIds: ['s'] }] }]
    }
    const head = (await latest()).operationId
    await ok('POST', '/api/admin/trips/import', { ...payload, dryRun: true })
    assert.equal((await latest()).operationId, head, 'dryRun 不該留下紀錄')

    await ok('POST', '/api/admin/trips/import', payload)
    assert.deepEqual(await counts(), before.map((n, i) => n + [1, 1, 2][i]))
    const op = await latest()
    assert.equal((await undo(op.operationId)).status, 200)
    assert.deepEqual(await counts(), before)
    // 復原匯入後再重做，整組都要回來
    assert.equal((await undo((await latest()).operationId)).status, 200)
    assert.deepEqual(await counts(), before.map((n, i) => n + [1, 1, 2][i]))
  })

  it('restores hero settings and linked snippets', async () => {
    const hero = await ok('GET', '/api/hero?page=home')
    await ok('PUT', '/api/admin/hero', { page: 'home', title: '被改掉的標題', mediaIds: [] })
    assert.equal((await undo((await latest()).operationId)).status, 200)
    const back = await ok('GET', '/api/hero?page=home')
    assert.deepEqual([back.title, back.images.map(i => i.id)], [hero.title, hero.images.map(i => i.id)])

    const snippet = await ok('POST', '/api/admin/snippets', { name: '範本', type: 'richtext', mode: 'reference', data: { html: '<p>條款</p>' } })
    await ok('POST', '/api/admin/trips/1/blocks/from-snippet', { snippetId: snippet.id })
    await ok('DELETE', `/api/admin/snippets/${snippet.id}`)
    assert.equal((await undo((await latest()).operationId)).status, 200)
    assert.ok((await trip(1)).blocks.some(b => b.snippetId === snippet.id && b.data.html.includes('條款')))
  })

  it('records nothing when a write fails validation or changes nothing', async () => {
    const head = (await latest()).operationId
    assert.equal((await http('PATCH', '/api/admin/trips/1', { title: '' })).status, 400)
    assert.equal((await http('PATCH', '/api/admin/batches/99999', { priceFrom: 1 })).status, 404)
    await ok('PATCH', '/api/admin/trips/1', { title: (await trip(1)).title })
    assert.equal((await latest()).operationId, head)
    assert.equal((await undo('not-existing-operation')).status, 404)
    assert.ok(!site.logs().includes('[change-log]'), site.logs())
  })

  it('pages through older operations without gaps', async () => {
    const all = (await ok('GET', '/api/admin/changes?limit=100')).operations.map(o => o.operationId)
    const paged = []
    for (let before = ''; ;) {
      const page = await ok('GET', `/api/admin/changes?limit=4${before}`)
      paged.push(...page.operations.map(o => o.operationId))
      if (!page.nextBefore) break
      before = `&before=${page.nextBefore}`
    }
    assert.ok(all.length > 8)
    assert.deepEqual(paged, all)
  })
})
