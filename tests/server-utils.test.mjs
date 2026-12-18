import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { importServerModule } from './helpers/server-loader.mjs'

const mediaUtils = await importServerModule('server/utils/media.ts')
const { resolveLocalUploadPath, readLocalUpload, deleteStoredImage } = mediaUtils
const { cropStoredImage } = await importServerModule('server/lib/media/crop.ts')
const { pickBatchFields } = await importServerModule('server/utils/batch-input.ts')
const { requirePositiveIntParam, assertValidSlug } = await importServerModule('server/utils/request.ts')
const { parseBlockData } = await importServerModule('server/utils/content-blocks.ts')

describe('server/utils/media.ts (B1)', () => {
  it('rejects path traversal, backslashes, null bytes, sqlite files, and paths outside uploads/', () => {
    const rejected = [
      '',
      '../package.json',
      'uploads/../dev.sqlite',
      'uploads/../../package.json',
      'uploads\\photo.jpg',
      'uploads/photo\0.jpg',
      '/uploads/photo.jpg',
      'dev.sqlite',
      'uploads/dev.sqlite',
      'uploads/SUB.SQLITE',
      'other/photo.jpg',
      'uploads',
      'uploads/'
    ]
    for (const key of rejected) {
      assert.equal(resolveLocalUploadPath(key), null, `expected key "${key}" to be rejected`)
    }

    const ok = resolveLocalUploadPath('uploads/photo.jpg')
    assert.ok(ok)
    assert.equal(ok, resolve('.data', 'uploads', 'photo.jpg'))
  })

  it('reads only safe uploads and never deletes files outside uploads/', async () => {
    const origCwd = process.cwd()
    const tempDir = mkdtempSync(join(tmpdir(), 'travel-media-test-'))
    try {
      process.chdir(tempDir)
      mkdirSync(join(tempDir, '.data', 'uploads'), { recursive: true })
      const dbPath = join(tempDir, '.data', 'dev.sqlite')
      const imgPath = join(tempDir, '.data', 'uploads', 'sample.png')
      writeFileSync(dbPath, 'sqlite-bytes')
      writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0]))

      assert.equal(await readLocalUpload('../package.json'), null)
      assert.equal(await readLocalUpload('dev.sqlite'), null)
      assert.equal(await readLocalUpload('uploads/../dev.sqlite'), null)

      const loaded = await readLocalUpload('uploads/sample.png')
      assert.ok(loaded)
      assert.equal(loaded.contentType, 'image/png')

      await deleteStoredImage({}, 'dev.sqlite')
      await deleteStoredImage({}, 'uploads/../dev.sqlite')
      assert.equal(existsSync(dbPath), true)

      await deleteStoredImage({}, 'uploads/sample.png')
      assert.equal(existsSync(imgPath), false)
    } finally {
      process.chdir(origCwd)
      rmSync(tempDir, { recursive: true, force: true })
    }
  })
})

describe('server/lib/media/crop.ts (B12)', () => {
  it('throws clean 501 createError when local canvas is unavailable', async () => {
    const origCwd = process.cwd()
    const tempDir = mkdtempSync(join(tmpdir(), 'travel-crop-test-'))
    const hook = registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === '@napi-rs/canvas') {
          throw Object.assign(new Error(`Cannot find package '@napi-rs/canvas'`), { code: 'ERR_MODULE_NOT_FOUND' })
        }
        return nextResolve(specifier, context)
      }
    })
    try {
      process.chdir(tempDir)
      mkdirSync(join(tempDir, '.data', 'uploads'), { recursive: true })
      writeFileSync(
        join(tempDir, '.data', 'uploads', 'src.png'),
        Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0])
      )

      await assert.rejects(
        () => cropStoredImage({}, 'uploads/src.png', { x: 0, y: 0, width: 0.5, height: 0.5 }),
        err => err.statusCode === 501 && err.code !== 'ERR_MODULE_NOT_FOUND'
      )
    } finally {
      hook.deregister()
      process.chdir(origCwd)
      rmSync(tempDir, { recursive: true, force: true })
    }
  })
})

describe('server/utils/batch-input.ts (B10)', () => {
  it('rejects impossible calendar dates and accepts valid dates', () => {
    assert.throws(
      () => pickBatchFields({ departureDate: '2026-02-31', returnDate: '2026-03-05' }),
      err => err.statusCode === 400
    )
    assert.throws(
      () => pickBatchFields({ departureDate: '2026-02-29', returnDate: '2026-03-01' }),
      err => err.statusCode === 400
    )
    assert.throws(
      () => pickBatchFields({ departureDate: '2026-03-10', returnDate: '2026-03-05' }),
      err => err.statusCode === 400
    )

    const ok = pickBatchFields({
      departureDate: '2026-03-01',
      returnDate: '2026-03-05',
      priceFrom: 39900,
      meetingPoint: '  桃園機場  '
    })
    assert.deepEqual(ok, {
      departureDate: '2026-03-01',
      returnDate: '2026-03-05',
      priceFrom: 39900,
      meetingPoint: '桃園機場'
    })
  })
})

describe('server/utils/request.ts', () => {
  it('validates positive integer route params', () => {
    for (const bad of [undefined, '', '0', '-1', '1.5', 'abc', '12abc']) {
      assert.throws(
        () => requirePositiveIntParam({ context: { params: { id: bad } } }, 'id'),
        err => err.statusCode === 400
      )
    }
    assert.equal(requirePositiveIntParam({ context: { params: { id: '42' } } }, 'id'), 42)
  })

  it('validates and trims slugs', () => {
    for (const bad of ['', '   ', 'Tokyo', 'tokyo_trip', '-tokyo', 'tokyo-', 'a--b', 123]) {
      assert.throws(
        () => assertValidSlug(bad),
        err => err.statusCode === 400
      )
    }
    assert.equal(assertValidSlug(' danang-5d '), 'danang-5d')
  })
})

describe('server/utils/content-blocks.ts', () => {
  it('parses both modern items[] and legacy days[] daily_itinerary blocks', () => {
    const modern = parseBlockData(JSON.stringify({
      items: [{ kind: 'day', day: 1, title: 'Day 1', html: '<p>Hi</p>' }]
    }))
    assert.deepEqual(modern, {
      items: [{ kind: 'day', day: 1, title: 'Day 1', html: '<p>Hi</p>' }]
    })

    const legacy = parseBlockData(JSON.stringify({
      days: [{ day: 1, title: 'Legacy', html: '<p>Old</p>' }]
    }))
    assert.deepEqual(legacy, {
      items: [{ kind: 'day', day: 1, title: 'Legacy', html: '<p>Old</p>' }]
    })
  })
})
