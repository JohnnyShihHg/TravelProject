import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SERVER_ENTRY = resolve(REPO_ROOT, '.output', 'server', 'index.mjs')

// 1x1 transparent PNG (67 bytes)
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
)

function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(err => (err ? reject(err) : resolvePort(port)))
    })
  })
}

async function waitForReady(baseUrl, child, getLogs) {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Server exited early with code ${child.exitCode}\n${getLogs()}`)
    }
    try {
      const res = await fetch(`${baseUrl}/api/trips`)
      if (res.ok) return
    } catch {
      // keep polling until server binds
    }
    await new Promise(r => setTimeout(r, 200))
  }
  throw new Error(`Timed out waiting for ${baseUrl}\n${getLogs()}`)
}

describe('HTTP integration against .output/server/index.mjs', () => {
  let tempDir
  let child
  let baseUrl

  before(async () => {
    assert.ok(
      existsSync(SERVER_ENTRY),
      `Built server entry not found at ${SERVER_ENTRY}. Run "npm run build" first.`
    )
    tempDir = mkdtempSync(join(tmpdir(), 'travel-http-test-'))
    const port = await getFreePort()
    baseUrl = `http://127.0.0.1:${port}`

    let logs = ''
    child = spawn(process.execPath, [SERVER_ENTRY], {
      cwd: tempDir,
      env: {
        ...process.env,
        HOST: '127.0.0.1',
        PORT: String(port),
        NITRO_HOST: '127.0.0.1',
        NITRO_PORT: String(port)
      },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    child.stdout.on('data', (chunk) => { logs += chunk.toString() })
    child.stderr.on('data', (chunk) => { logs += chunk.toString() })

    await waitForReady(baseUrl, child, () => logs)
  })

  after(async () => {
    if (child && child.exitCode === null) {
      const exited = new Promise(r => child.once('exit', r))
      child.kill()
      await Promise.race([exited, new Promise(r => setTimeout(r, 5000))])
    }
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true })
    }
  })

  async function apiJson(path, init) {
    const res = await fetch(`${baseUrl}${path}`, init)
    const text = await res.text()
    let data
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = text
    }
    return { status: res.status, headers: res.headers, data }
  }

  it('serves SSR pages and core JSON APIs', async () => {
    for (const path of ['/', '/trips', '/admin']) {
      const res = await fetch(`${baseUrl}${path}`)
      const html = await res.text()
      assert.equal(res.status, 200, `${path} should return 200`)
      assert.ok((res.headers.get('content-type') || '').includes('text/html'))
      assert.ok(html.includes('<html'))
    }

    const trips = await apiJson('/api/trips')
    assert.equal(trips.status, 200)
    assert.ok(Array.isArray(trips.data) && trips.data.length > 0)

    const dests = await apiJson('/api/admin/destinations')
    assert.equal(dests.status, 200)
    assert.ok(Array.isArray(dests.data) && dests.data.some(d => d.slug === 'tokyo'))

    const adminTrips = await apiJson('/api/admin/trips')
    assert.equal(adminTrips.status, 200)
    assert.ok(Array.isArray(adminTrips.data) && adminTrips.data.length > 0)
  })

  it('B1: blocks path traversal and sqlite access on /media/*', async () => {
    for (const bad of ['/media/..%2Fpackage.json', '/media/dev.sqlite', '/media/uploads%2F..%2Fdev.sqlite']) {
      const res = await fetch(`${baseUrl}${bad}`)
      const text = await res.text()
      assert.ok(res.status === 400 || res.status === 404, `${bad} returned ${res.status}`)
      assert.equal(text.includes('"TravelProject"'), false)
    }
  })

  it('R1 #4: sets cache-control: no-store on /mcp', async () => {
    const postRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'accept': 'application/json, text/event-stream'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'http-integration-test', version: '1.0.0' }
        }
      })
    })
    assert.equal(postRes.status, 200)
    assert.ok((postRes.headers.get('cache-control') || '').includes('no-store'))

    const getRes = await fetch(`${baseUrl}/mcp`)
    assert.ok((getRes.headers.get('cache-control') || '').includes('no-store'))
  })

  it('B3 & B8: preserves cover status on re-attach and enforces 409 delete protection across all references', async () => {
    const dests = await apiJson('/api/admin/destinations')
    const tokyo = dests.data.find(d => d.slug === 'tokyo')
    assert.ok(tokyo)

    const spots = await apiJson('/api/admin/spots')
    assert.equal(spots.status, 200)
    assert.ok(Array.isArray(spots.data) && spots.data.length > 0)
    const spotId = spots.data[0].id

    const form = new FormData()
    form.append('file', new Blob([TINY_PNG], { type: 'image/png' }), 'tiny.png')
    form.append('destinationIds', String(tokyo.id))
    const uploaded = await apiJson('/api/admin/media', { method: 'POST', body: form })
    assert.equal(uploaded.status, 200)
    const mediaId = uploaded.data.id
    const mediaUrl = uploaded.data.url

    // B3: attaching existing cover image without isCover preserves isCover: true
    const createdTrip = await apiJson('/api/admin/trips', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'B3 Cover Test', summary: 'Summary', days: 2 })
    })
    assert.equal(createdTrip.status, 200)
    const tripId = createdTrip.data.id

    const setCover = await apiJson(`/api/admin/trips/${tripId}/images`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mediaId, isCover: true })
    })
    assert.equal(setCover.status, 200)
    assert.equal(setCover.data.isCover, true)

    const reattach = await apiJson(`/api/admin/trips/${tripId}/images`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mediaId })
    })
    assert.equal(reattach.status, 200)
    assert.equal(reattach.data.isCover, true)

    const tripDetail = await apiJson(`/api/admin/trips/${tripId}`)
    assert.equal(tripDetail.data.images.find(i => i.mediaId === mediaId)?.isCover, true)

    // Remove trip before testing B8 references independently
    assert.equal((await apiJson(`/api/admin/trips/${tripId}`, { method: 'DELETE' })).status, 200)

    // B8.1: heroImages blocks delete with 409
    assert.equal((await apiJson('/api/admin/hero', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ page: 'about', mediaIds: [mediaId] })
    })).status, 200)
    assert.equal((await apiJson(`/api/admin/media/${mediaId}`, { method: 'DELETE' })).status, 409)
    assert.equal((await apiJson('/api/admin/hero', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ page: 'about', mediaIds: [] })
    })).status, 200)

    // B8.2: heroContent.ogMediaId blocks delete with 409
    assert.equal((await apiJson('/api/admin/hero', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ page: 'home', title: 'Hero Title', mediaIds: [], ogMediaId: mediaId })
    })).status, 200)
    assert.equal((await apiJson(`/api/admin/media/${mediaId}`, { method: 'DELETE' })).status, 409)
    assert.equal((await apiJson('/api/admin/hero', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ page: 'home', title: 'Hero Title', mediaIds: [], ogMediaId: null })
    })).status, 200)

    // B8.3: contentBlocks (spotCard.imageMediaId and inline <img>) block delete with 409
    const b8Trip = await apiJson('/api/admin/trips', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'B8 Block Test', summary: 'Summary', days: 1 })
    })
    const b8TripId = b8Trip.data.id

    const cardBlock = await apiJson(`/api/admin/trips/${b8TripId}/blocks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        type: 'daily_itinerary',
        data: { items: [{ kind: 'spotCard', id: 'sc-b8', spotId, imageMediaId: mediaId }] }
      })
    })
    assert.equal(cardBlock.status, 200)
    assert.equal((await apiJson(`/api/admin/media/${mediaId}`, { method: 'DELETE' })).status, 409)
    assert.equal((await apiJson(`/api/admin/blocks/${cardBlock.data.id}`, { method: 'DELETE' })).status, 200)

    const htmlBlock = await apiJson(`/api/admin/trips/${b8TripId}/blocks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        type: 'richtext',
        data: { html: `<p><img src="${mediaUrl}" alt="test"></p>` }
      })
    })
    assert.equal(htmlBlock.status, 200)
    assert.equal((await apiJson(`/api/admin/media/${mediaId}`, { method: 'DELETE' })).status, 409)
    assert.equal((await apiJson(`/api/admin/trips/${b8TripId}`, { method: 'DELETE' })).status, 200)

    // B8.4: contentSnippets blocks delete with 409
    const snippet = await apiJson('/api/admin/snippets', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'B8 Snippet',
        type: 'richtext',
        data: { html: `<p><img src="${mediaUrl}" alt="snippet"></p>` }
      })
    })
    assert.equal(snippet.status, 200)
    assert.equal((await apiJson(`/api/admin/media/${mediaId}`, { method: 'DELETE' })).status, 409)
    assert.equal((await apiJson(`/api/admin/snippets/${snippet.data.id}`, { method: 'DELETE' })).status, 200)

    // Finally deletable when unreferenced
    assert.equal((await apiJson(`/api/admin/media/${mediaId}`, { method: 'DELETE' })).status, 200)
  })

  it('B11: validates [id] params, FK targets, blockIds reorder payload, and ?destination= media links', async () => {
    assert.equal((await apiJson('/api/admin/trips/abc')).status, 400)
    assert.equal((await apiJson('/api/admin/trips/0')).status, 400)

    const missingTripBlock = await apiJson('/api/admin/trips/999999/blocks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'richtext', data: { html: '<p>x</p>' } })
    })
    assert.equal(missingTripBlock.status, 404)

    const adminTrips = await apiJson('/api/admin/trips')
    const existingTripId = adminTrips.data[0].id

    const missingSnippet = await apiJson(`/api/admin/trips/${existingTripId}/blocks/from-snippet`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ snippetId: 999999 })
    })
    assert.equal(missingSnippet.status, 404)

    const badReorder = await apiJson(`/api/admin/trips/${existingTripId}/blocks/reorder`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ blockIds: 'invalid' })
    })
    assert.equal(badReorder.status, 400)

    const filteredMedia = await apiJson('/api/admin/media?destination=tokyo')
    assert.equal(filteredMedia.status, 200)
    assert.ok(Array.isArray(filteredMedia.data) && filteredMedia.data.length > 0)
    for (const item of filteredMedia.data) {
      assert.ok(Array.isArray(item.destinations))
      assert.ok(Array.isArray(item.spots))
    }
  })

  it('renders the compact print mode only with ?pdf=compact', async () => {
    const trips = await (await fetch(`${baseUrl}/api/trips`)).json()
    const { slug } = (Array.isArray(trips) ? trips : trips.items ?? trips.trips)[0]
    const full = await (await fetch(`${baseUrl}/trips/${slug}`)).text()
    const compact = await (await fetch(`${baseUrl}/trips/${slug}?pdf=compact`)).text()
    assert.ok(!full.includes('class="pdf-compact"'))
    assert.ok(compact.includes('class="pdf-compact"'))
  })
})
