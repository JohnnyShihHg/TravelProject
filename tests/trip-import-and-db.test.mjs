import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { importServerModule } from './helpers/server-loader.mjs'

const schema = await importServerModule('server/database/schema.ts')
const { LOCAL_SCHEMA_SQL } = await importServerModule('server/lib/db/schema.ts')
const { applyLocalColumnMigrations } = await importServerModule('server/lib/db/local-migrations.ts')
const { validateTripImport } = await importServerModule('server/utils/trip-import.ts')
const { findUnusedMedia } = await importServerModule('server/utils/trip-import-jobs.ts')
const { enrichTrip } = await importServerModule('server/utils/trips.ts')

function openTempDb() {
  const dir = mkdtempSync(join(tmpdir(), 'travel-db-test-'))
  const sqlite = new Database(join(dir, 'test.sqlite'))
  sqlite.pragma('foreign_keys = ON')
  return {
    sqlite,
    cleanup() {
      sqlite.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

describe('server/utils/db/local-migrations.ts (B6)', () => {
  it('upgrades a pre-0007 schema with hero_content.subtitle and missing og_media_id', () => {
    const { sqlite, cleanup } = openTempDb()
    try {
      sqlite.exec(`
        CREATE TABLE trips (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          slug TEXT NOT NULL UNIQUE,
          title TEXT NOT NULL,
          summary TEXT NOT NULL,
          days INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'draft',
          is_featured INTEGER NOT NULL DEFAULT 0,
          rank INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (current_timestamp),
          updated_at TEXT NOT NULL DEFAULT (current_timestamp)
        );
        CREATE TABLE batches (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
          departure_date TEXT NOT NULL,
          return_date TEXT NOT NULL,
          flight_info TEXT,
          meeting_point TEXT,
          price_info TEXT,
          group_size INTEGER,
          created_at TEXT NOT NULL DEFAULT (current_timestamp)
        );
        CREATE TABLE destinations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          slug TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          type TEXT NOT NULL,
          parent_id INTEGER REFERENCES destinations(id) ON DELETE SET NULL,
          is_domestic INTEGER NOT NULL DEFAULT 0,
          description TEXT,
          cover_media_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
          rank INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (current_timestamp)
        );
        CREATE TABLE spots (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          slug TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          destination_id INTEGER REFERENCES destinations(id) ON DELETE SET NULL,
          description TEXT,
          address TEXT,
          lat TEXT,
          lng TEXT,
          cover_media_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL DEFAULT (current_timestamp)
        );
        CREATE TABLE tags (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          slug TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL UNIQUE
        );
        CREATE TABLE trip_tags (
          trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
          tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE
        );
        CREATE TABLE media (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          r2_key TEXT NOT NULL,
          url TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (current_timestamp)
        );
        CREATE TABLE media_destinations (
          media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
          destination_id INTEGER NOT NULL REFERENCES destinations(id) ON DELETE CASCADE
        );
        CREATE TABLE content_snippets (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          type TEXT NOT NULL,
          data TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (current_timestamp)
        );
        CREATE TABLE content_blocks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
          type TEXT NOT NULL,
          sort_order INTEGER NOT NULL DEFAULT 0,
          data TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (current_timestamp)
        );
        CREATE TABLE hero_content (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          title TEXT NOT NULL,
          subtitle TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL DEFAULT (current_timestamp)
        );
        CREATE TABLE hero_images (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          page TEXT NOT NULL DEFAULT 'home',
          media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
          sort_order INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE contact_submissions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          phone TEXT,
          email TEXT,
          interested_trip_id INTEGER REFERENCES trips(id) ON DELETE SET NULL,
          message TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (current_timestamp)
        );
      `)
      sqlite.prepare("INSERT INTO hero_content (title, subtitle) VALUES ('無穹旅行社', '帶你走進每一段值得記住的旅程')").run()
      sqlite.prepare("INSERT INTO contact_submissions (name, message) VALUES ('王小明', '想詢問行程')").run()

      applyLocalColumnMigrations(sqlite)

      const heroCols = sqlite.prepare('PRAGMA table_info(hero_content)').all().map(c => c.name)
      assert.ok(heroCols.includes('og_media_id'))
      assert.equal(heroCols.includes('subtitle'), false)

      const heroRow = sqlite.prepare('SELECT title, og_media_id FROM hero_content').get()
      assert.equal(heroRow.title, '帶你走進每一段值得記住的旅程')
      assert.equal(heroRow.og_media_id, null)

      const contactRow = sqlite.prepare('SELECT is_read FROM contact_submissions').get()
      assert.equal(contactRow.is_read, 1)
    } finally {
      cleanup()
    }
  })
})

describe('server/utils/trip-import.ts (B9)', () => {
  it('rejects country with parent, city under city, cyclic newDestinations, and invalid dates', async () => {
    const { sqlite, cleanup } = openTempDb()
    try {
      sqlite.exec(LOCAL_SCHEMA_SQL)
      const db = drizzle(sqlite, { schema })

      const existingCountry = db.insert(schema.destinations).values({
        slug: 'japan', name: '日本', type: 'country'
      }).returning().get()
      const existingCity = db.insert(schema.destinations).values({
        slug: 'tokyo', name: '東京', type: 'city', parentId: existingCountry.id
      }).returning().get()

      const baseTrip = {
        trip: { title: '測試行程', summary: '摘要', days: 3 },
        blocks: [{ type: 'highlights', html: '<p>Highlight</p>' }]
      }

      const res1 = await validateTripImport(db, {
        ...baseTrip,
        newDestinations: [
          { ref: 'c1', name: '台灣', slug: 'taiwan', type: 'country', parent: existingCountry.id },
          { ref: 'city1', name: '新宿', slug: 'shinjuku', type: 'city', parent: existingCity.id }
        ],
        batches: [{ departureDate: '2026-02-31', returnDate: '2026-03-05' }]
      })
      assert.ok(res1.errors.some(e => e.path === 'newDestinations[0].parent'))
      assert.ok(res1.errors.some(e => e.path === 'newDestinations[1].parent'))
      assert.ok(res1.errors.some(e => e.path === 'batches[0].departureDate'))

      const resCycle = await validateTripImport(db, {
        ...baseTrip,
        newDestinations: [
          { ref: 'a', name: '地A', slug: 'place-a', type: 'city', parent: 'b' },
          { ref: 'b', name: '地B', slug: 'place-b', type: 'city', parent: 'a' }
        ]
      })
      assert.ok(resCycle.errors.some(e => e.path === 'newDestinations[0].parent' && e.message.includes('循環')))
      assert.ok(resCycle.errors.some(e => e.path === 'newDestinations[1].parent' && e.message.includes('循環')))
    } finally {
      cleanup()
    }
  })
})

describe('server/utils/trip-import-jobs.ts (B8)', () => {
  it('detects spotCard.imageMediaId accurately without substring false positives', async () => {
    const { sqlite, cleanup } = openTempDb()
    try {
      sqlite.exec(LOCAL_SCHEMA_SQL)
      const db = drizzle(sqlite, { schema })

      const insertMedia = (key) => {
        return db.insert(schema.media).values({ r2Key: key, url: `/media/${key}` }).returning().get()
      }
      const m1 = insertMedia('uploads/m1.webp') // id = 1, unused!
      for (let i = 2; i <= 11; i++) insertMedia(`uploads/filler-${i}.webp`)
      const m12 = insertMedia('uploads/m12.webp') // id = 12, used via spotCard.imageMediaId
      const m13 = insertMedia('uploads/m13.webp') // id = 13, used via snippet inline <img>
      const m14 = insertMedia('uploads/m14.webp') // id = 14, used via heroImages
      const m15 = insertMedia('uploads/m15.webp') // id = 15, used via heroContent.ogMediaId

      assert.equal(m1.id, 1)
      assert.equal(m12.id, 12)

      const trip = db.insert(schema.trips).values({
        slug: 'test-trip', title: 'Test', summary: 'Sum', days: 2
      }).returning().get()
      const spot = db.insert(schema.spots).values({
        slug: 'test-spot', name: 'Spot'
      }).returning().get()

      db.insert(schema.contentBlocks).values({
        tripId: trip.id,
        type: 'daily_itinerary',
        sortOrder: 0,
        data: JSON.stringify({
          items: [{ kind: 'spotCard', id: 'sc-1', spotId: spot.id, imageMediaId: m12.id }]
        })
      }).run()

      db.insert(schema.contentSnippets).values({
        name: 'Snippet',
        type: 'richtext',
        data: JSON.stringify({ html: `<p><img src="/media/${m13.r2Key}"></p>` })
      }).run()

      db.insert(schema.heroImages).values({
        page: 'home', mediaId: m14.id, sortOrder: 0
      }).run()

      db.insert(schema.heroContent).values({
        title: 'Hero', ogMediaId: m15.id
      }).run()

      const unused = await findUnusedMedia(db, [m1.id, m12.id, m13.id, m14.id, m15.id])
      assert.deepEqual(unused.map(u => u.id), [m1.id])
    } finally {
      cleanup()
    }
  })
})

describe('server/utils/trips.ts (B4)', () => {
  it('computes nextBatch using Taiwan UTC+8 date rather than UTC date', async (t) => {
    const { sqlite, cleanup } = openTempDb()
    try {
      sqlite.exec(LOCAL_SCHEMA_SQL)
      const db = drizzle(sqlite, { schema })

      const trip = db.insert(schema.trips).values({
        slug: 'tw-date-trip', title: 'TW Date', summary: 'Sum', days: 3, status: 'published'
      }).returning().get()

      db.insert(schema.batches).values([
        { tripId: trip.id, departureDate: '2026-05-01', returnDate: '2026-05-03' },
        { tripId: trip.id, departureDate: '2026-05-02', returnDate: '2026-05-04' }
      ]).run()

      // 2026-05-01 17:00 UTC == 2026-05-02 01:00 Asia/Taipei
      t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-05-01T17:00:00Z') })
      const enriched = await enrichTrip(db, trip)
      assert.equal(enriched.nextBatch?.departureDate, '2026-05-02')
    } finally {
      cleanup()
    }
  })
})
