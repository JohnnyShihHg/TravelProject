import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createSiteTools } from '../shared/mcp/tools.js'
import { createSchemas } from '../shared/mcp/schemas.js'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const mcpZodEntry = resolve(REPO_ROOT, 'mcp', 'node_modules', 'zod', 'index.js')
const { z } = existsSync(mcpZodEntry)
  ? await import(pathToFileURL(mcpZodEntry).href)
  : await import('zod')

function createMockServer() {
  const tools = new Map()
  const prompts = new Map()
  return {
    tools,
    prompts,
    registerTool(name, config, handler) {
      tools.set(name, { config, handler })
    },
    registerPrompt(name, config, handler) {
      prompts.set(name, { config, handler })
    }
  }
}

describe('shared/mcp/tools.js & schemas.js', () => {
  it('registers all expected tools and prompt with instructions', () => {
    const siteTools = createSiteTools({
      z,
      siteUrl: 'https://example.test',
      local: false,
      request: async () => new Response('{}', { status: 200 })
    })

    assert.equal(typeof siteTools.instructions, 'string')
    assert.ok(siteTools.instructions.length > 100)
    assert.equal(typeof siteTools.register, 'function')

    const server = createMockServer()
    siteTools.register(server)

    const expectedTools = [
      'list_places',
      'get_import',
      'view_page',
      'crop_image',
      'cleanup_import',
      'import_trip',
      'list_trips',
      'get_trip',
      'update_trip',
      'update_trip_images',
      'update_block',
      'add_block',
      'delete_block',
      'add_batch',
      'update_batch',
      'delete_batch',
      'create_destination',
      'update_destination',
      'delete_destination',
      'create_spot',
      'update_spot',
      'delete_spot',
      'set_trip_status',
      'delete_trip',
      'update_batches',
      'reorder_blocks',
      'list_tags',
      'create_tag',
      'update_tag',
      'delete_tag',
      'get_hero',
      'update_hero',
      'list_snippets',
      'create_snippet',
      'update_snippet',
      'delete_snippet',
      'add_block_from_snippet',
      'list_media',
      'view_media',
      'update_media_links',
      'delete_media',
      'list_changes',
      'undo_change'
    ]
    for (const name of expectedTools) {
      assert.ok(server.tools.has(name), `missing tool: ${name}`)
    }
    assert.ok(server.prompts.has('import_trip_from_pdf'))
  })

  it('B9: add_block and update_block reject non-numeric spotCard.spotId', async () => {
    const calls = []
    const siteTools = createSiteTools({
      z,
      siteUrl: 'https://example.test',
      local: false,
      request: async (path, init) => {
        calls.push({ path, init })
        if (path === '/api/admin/trips/1') {
          return new Response(JSON.stringify({ id: 1, blocks: [{ id: 10, type: 'daily_itinerary' }] }), { status: 200 })
        }
        return new Response(JSON.stringify({ id: 11, ok: true }), { status: 200 })
      }
    })
    const server = createMockServer()
    siteTools.register(server)

    const addBlock = server.tools.get('add_block')
    const stringSpotPayload = {
      tripId: 1,
      block: {
        type: 'daily_itinerary',
        items: [{ kind: 'spotCard', spotId: '12', caption: 'Test' }]
      }
    }
    const schemaObj = z.object(addBlock.config.inputSchema)
    assert.equal(schemaObj.safeParse(stringSpotPayload).success, true)

    const res = await addBlock.handler(stringSpotPayload)
    assert.equal(res.isError, true)
    assert.equal(calls.length, 0)

    const numericSpotPayload = {
      tripId: 1,
      block: {
        type: 'daily_itinerary',
        items: [{ kind: 'spotCard', spotId: 12, caption: 'Test' }]
      }
    }
    const okRes = await addBlock.handler(numericSpotPayload)
    assert.notEqual(okRes.isError, true)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].path, '/api/admin/trips/1/blocks')

    const updateBlock = server.tools.get('update_block')
    const updateErr = await updateBlock.handler({ tripId: 1, blockId: 10, block: stringSpotPayload.block })
    assert.equal(updateErr.isError, true)

    // day.spotIds 也不允許字串 ref，且數字 id 寫回前會自動移除展開的 day.spots 快照
    const callsBeforeDayErr = calls.length
    const stringDaySpotPayload = {
      tripId: 1,
      block: {
        type: 'daily_itinerary',
        items: [{ kind: 'day', day: 1, title: 'D1', html: '<p>概要</p>', spotIds: ['ref-spot'] }]
      }
    }
    const dayStrErr = await addBlock.handler(stringDaySpotPayload)
    assert.equal(dayStrErr.isError, true)
    assert.equal(calls.length, callsBeforeDayErr)

    const numericDaySpotPayload = {
      tripId: 1,
      blockId: 10,
      block: {
        type: 'daily_itinerary',
        items: [{ kind: 'day', day: 1, title: 'D1', html: '<p>概要</p>', spotIds: [12, 15] }]
      }
    }
    const dayOk = await updateBlock.handler(numericDaySpotPayload)
    assert.notEqual(dayOk.isError, true)
    assert.ok(siteTools.instructions.includes('day.spotIds'))
    assert.ok(siteTools.instructions.includes('嚴禁把 PDF 裡的行程與景點介紹大幅縮寫或刪減'))
  })

  it('B9/B10: dateStr schema rejects invalid calendar dates and accepts valid ones', () => {
    const { dateStr } = createSchemas(z)
    assert.equal(dateStr.safeParse('2026-02-31').success, false)
    assert.equal(dateStr.safeParse('2026-02-29').success, false)
    assert.equal(dateStr.safeParse('2026-13-01').success, false)
    assert.equal(dateStr.safeParse('2024-02-29').success, true)
    assert.equal(dateStr.safeParse('2026-03-01').success, true)

    const server = createMockServer()
    createSiteTools({
      z,
      siteUrl: 'https://example.test',
      local: false,
      request: async () => new Response('{}')
    }).register(server)
    const addBatchSchema = z.object(server.tools.get('add_batch').config.inputSchema)
    assert.equal(
      addBatchSchema.safeParse({ tripId: 1, departureDate: '2026-02-31', returnDate: '2026-03-05' }).success,
      false
    )
    assert.equal(
      addBatchSchema.safeParse({ tripId: 1, departureDate: '2026-03-01', returnDate: '2026-03-05' }).success,
      true
    )
  })
})
