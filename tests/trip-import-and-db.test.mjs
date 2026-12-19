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
const { validateTripImport, applyTripImport } = await importServerModule('server/utils/trip-import.ts')
const { getTripBlocks } = await importServerModule('server/lib/trips/blocks.ts')
const { sanitizeBlockData } = await importServerModule('server/utils/sanitize-html-content.ts')
const { findUnusedMedia } = await importServerModule('server/utils/trip-import-jobs.ts')
const { enrichTrip, listPublishedTrips } = await importServerModule('server/utils/trips.ts')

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

  it('blocks same-name spot or city conflicts across different regions while allowing same-country parent/child reuse', async () => {
    const { sqlite, cleanup } = openTempDb()
    try {
      sqlite.exec(LOCAL_SCHEMA_SQL)
      const db = drizzle(sqlite, { schema })

      const china = db.insert(schema.destinations).values({ slug: 'china', name: '中國', type: 'country' }).returning().get()
      const kashgar = db.insert(schema.destinations).values({ slug: 'kashgar', name: '喀什', type: 'city', parentId: china.id }).returning().get()
      const altay = db.insert(schema.destinations).values({ slug: 'altay', name: '阿勒泰', type: 'city', parentId: china.id }).returning().get()
      const japan = db.insert(schema.destinations).values({ slug: 'japan', name: '日本', type: 'country' }).returning().get()
      const mediaRow = db.insert(schema.media).values({ r2Key: 'uploads/lake.webp', url: '/media/uploads/lake.webp' }).returning().get()
      const existingLake = db.insert(schema.spots).values({
        slug: 'baisha-lake', name: '白沙湖', destinationId: kashgar.id, description: '喀什白沙湖介紹'
      }).returning().get()

      // 同名景點在不同城市（阿勒泰 vs 喀什）→ 應該擋下
      const spotConflict = await validateTripImport(db, {
        newSpots: [{ ref: 'lake', name: '白沙湖', slug: 'baisha-lake', destination: altay.id, description: '阿勒泰白沙湖' }],
        trip: { title: '北疆行程', summary: '摘要', days: 5, destinationIds: [altay.id], spotIds: ['lake'] },
        blocks: [{ type: 'daily_itinerary', items: [{ kind: 'day', day: 1, title: 'D1', html: '<p>概要</p>', spotIds: ['lake'] }] }]
      })
      assert.ok(spotConflict.errors.some(e => e.path === 'newSpots[0]' && e.message.includes('地點不一致')))

      // 同名城市在不同國家（日本 vs 中國）→ 應該擋下
      const cityConflict = await validateTripImport(db, {
        newDestinations: [{ ref: 'kashgar2', name: '喀什', slug: 'kashgar-jp', type: 'city', parent: japan.id }],
        trip: { title: '測試', summary: '摘要', days: 3, destinationIds: ['kashgar2'] },
        blocks: [{ type: 'highlights', html: '<p>亮點</p>' }]
      })
      assert.ok(cityConflict.errors.some(e => e.path === 'newDestinations[0]' && e.message.includes('所屬國家不同')))

      // 同名景點指定上層國家（中國 = 喀什的 parent）→ 同一國家的上下層，應允許沿用，且照片掛到景點實際所在的喀什
      const sameCountryOk = await validateTripImport(db, {
        newSpots: [{ ref: 'lake', name: '白沙湖', slug: 'baisha-lake', destination: china.id, description: '完整介紹', coverMediaId: mediaRow.id }],
        trip: { title: '南疆行程', summary: '摘要', days: 5, destinationIds: [kashgar.id], spotIds: ['lake'] },
        blocks: [{ type: 'daily_itinerary', items: [{ kind: 'day', day: 1, title: 'D1', html: '<p>概要</p>', spotIds: ['lake'] }] }]
      })
      assert.equal(sameCountryOk.errors.length, 0)

      const applied = await applyTripImport(db, {
        newSpots: [{ ref: 'lake', name: '白沙湖', slug: 'baisha-lake', destination: china.id, description: '完整介紹', coverMediaId: mediaRow.id }],
        trip: { title: '南疆行程', summary: '摘要', days: 5, destinationIds: [kashgar.id] },
        blocks: [{ type: 'daily_itinerary', items: [{ kind: 'day', day: 1, title: 'D1', html: '<p>概要</p>', spotIds: ['lake'] }] }]
      })
      assert.deepEqual(applied.reusedSpots, [existingLake.id])

      // 照片應掛在既有景點實際所在的喀什，而非傳入的中國
      const linkedDestIds = sqlite.prepare('SELECT destination_id FROM media_destinations WHERE media_id = ?').all(mediaRow.id).map(r => r.destination_id)
      assert.ok(linkedDestIds.includes(kashgar.id))
      assert.equal(linkedDestIds.includes(china.id), false)

      // 即使 payload.trip.spotIds 沒填，applyTripImport 仍自動合併 day.spotIds 進 trip_spots
      const linkedSpotIds = sqlite.prepare('SELECT spot_id FROM trip_spots WHERE trip_id = ?').all(applied.trip.id).map(r => r.spot_id)
      assert.deepEqual(linkedSpotIds, [existingLake.id])

      // getTripBlocks 應依路線順序展開 day.spots，且 sanitizeBlockData 寫回前會濾掉 day.spots 快照
      const blocks = await getTripBlocks(db, applied.trip.id)
      const dayItem = blocks[0].data.items[0]
      assert.deepEqual(dayItem.spotIds, [existingLake.id])
      assert.equal(dayItem.spots.length, 1)
      assert.equal(dayItem.spots[0].name, '白沙湖')
      assert.equal(dayItem.spots[0].coverImageUrl, '/media/uploads/lake.webp')

      const sanitized = sanitizeBlockData(blocks[0].data)
      assert.equal('spots' in sanitized.items[0], false)
      assert.deepEqual(sanitized.items[0].spotIds, [existingLake.id])
    } finally {
      cleanup()
    }
  })

  it('warns when daily_itinerary has no bound spots or newSpots are unreferenced', async () => {
    const { sqlite, cleanup } = openTempDb()
    try {
      sqlite.exec(LOCAL_SCHEMA_SQL)
      const db = drizzle(sqlite, { schema })

      const resEmpty = await validateTripImport(db, {
        trip: { title: '無景點行程', summary: '摘要', days: 2 },
        blocks: [{ type: 'daily_itinerary', items: [{ kind: 'day', day: 1, title: 'D1', html: '<p>概要</p>' }] }]
      })
      assert.ok(resEmpty.warnings.some(w => w.path === 'trip.spotIds' && w.message.includes('day.spotIds')))

      const resUnused = await validateTripImport(db, {
        newSpots: [{ ref: 'orphan', name: '孤兒景點', slug: 'orphan-spot', description: '完整介紹' }],
        trip: { title: '漏綁景點行程', summary: '摘要', days: 2 },
        blocks: [{ type: 'daily_itinerary', items: [{ kind: 'day', day: 1, title: 'D1', html: '<p>概要</p>' }] }]
      })
      assert.ok(resUnused.warnings.some(w => w.path === 'newSpots[0]' && w.message.includes('day.spotIds')))
    } finally {
      cleanup()
    }
  })

  it('warns by name about spots attached to the trip but not to any day', async () => {
    const { sqlite, cleanup } = openTempDb()
    try {
      sqlite.exec(LOCAL_SCHEMA_SQL)
      const db = drizzle(sqlite, { schema })
      sqlite.exec(`INSERT INTO spots (id, name, slug) VALUES (1, '既有甲', 'old-a'), (2, '既有乙', 'old-b')`)

      const validate = (spotIds, items) => validateTripImport(db, {
        newSpots: [
          { ref: 'new-c', name: '新建丙', slug: 'new-c', description: '完整介紹' },
          { ref: 'reuse-a', name: '既有甲', slug: 'old-a', description: '完整介紹' }
        ],
        trip: { title: '行程', summary: '摘要', days: 1, spotIds },
        blocks: [{ type: 'daily_itinerary', items }]
      })
      const day = spotIds => ({ kind: 'day', day: 1, title: 'D1', html: '<p>概要</p>', ...(spotIds ? { spotIds } : {}) })
      const unbound = res => res.warnings.filter(w => w.message.includes('沒有綁到任何一天'))

      // 全部只掛在整趟行程
      const none = unbound(await validate([1, 'new-c'], [day()]))
      assert.equal(none.length, 1)
      assert.equal(none[0].path, 'trip.spotIds')
      assert.ok(none[0].message.includes('「既有甲」、「新建丙」'))

      // 只漏一個時只點名那一個；景點小卡也算綁到那一天
      const partial = unbound(await validate([1, 2, 'new-c'], [day(['new-c']), { kind: 'spotCard', spotId: 2 }]))
      assert.equal(partial.length, 1)
      assert.ok(partial[0].message.startsWith('「既有甲」只掛在'))

      // 同一個景點一邊用 ref、一邊用數字 id，不能誤報
      assert.equal(unbound(await validate([1], [day(['reuse-a', 'new-c'])])).length, 0)
    } finally {
      cleanup()
    }
  })

  it('compares site and PDF intros for reused spots, never overwrites, and fills only empty ones', async () => {
    const { sqlite, cleanup } = openTempDb()
    try {
      sqlite.exec(LOCAL_SCHEMA_SQL)
      const db = drizzle(sqlite, { schema })
      sqlite.exec(`INSERT INTO spots (id, name, slug, description) VALUES
        (1, '甲沙灘', 'beach-a', '網站原本寫的甲沙灘介紹。'), (2, '乙古鎮', 'town-b', NULL)`)
      const payload = {
        newSpots: [
          { ref: 'a', name: '甲沙灘', slug: 'beach-a', description: 'PDF 寫的甲沙灘介紹，多了歷史。' },
          { ref: 'b', name: '乙古鎮', slug: 'town-b', description: 'PDF 寫的乙古鎮介紹。' }
        ],
        trip: { title: '補足測試', summary: '摘要', days: 1 },
        blocks: [{ type: 'daily_itinerary', items: [{ kind: 'day', day: 1, title: 'D1', html: '', spotIds: ['a', 'b'] }] }]
      }
      const res = await validateTripImport(db, payload)
      assert.deepEqual(res.errors, [])
      const merge = res.warnings.filter(w => w.path.endsWith('.description') && w.message.includes('【網站版】'))
      assert.equal(merge.length, 1)
      assert.equal(merge[0].path, 'newSpots[0].description')
      assert.ok(merge[0].message.includes('【網站版】網站原本寫的甲沙灘介紹。'))
      assert.ok(merge[0].message.includes('【PDF 版】PDF 寫的甲沙灘介紹，多了歷史。'))

      await applyTripImport(db, payload)
      const rows = sqlite.prepare('SELECT id, description FROM spots ORDER BY id').all()
      assert.equal(rows.length, 2)
      assert.equal(rows[0].description, '網站原本寫的甲沙灘介紹。')
      assert.equal(rows[1].description, 'PDF 寫的乙古鎮介紹。')
    } finally {
      cleanup()
    }
  })

  it('warns when the day text repeats a spot intro or is suspiciously long', async () => {
    const { sqlite, cleanup } = openTempDb()
    try {
      sqlite.exec(LOCAL_SCHEMA_SQL)
      const db = drizzle(sqlite, { schema })
      const intro = '以柔軟潔白細膩的沙質著稱，適合散步踏浪與欣賞海灣日落。免費開放的空間與便利的交通也很受歡迎。'
      sqlite.exec(`INSERT INTO spots (id, name, slug, description) VALUES (1, '甲沙灘', 'beach-a', '${intro}')`)
      const check = async (html, spotIds = [1]) => (await validateTripImport(db, {
        trip: { title: '行程', summary: '摘要', days: 1 },
        blocks: [{ type: 'daily_itinerary', items: [{ kind: 'day', day: 1, title: 'D1', html, spotIds }] }]
      })).warnings.filter(w => w.path.endsWith('.html')).map(w => w.message)

      // 排版或標點不同也要認得出來
      const repeated = await check(`<p><strong>甲沙灘</strong>：以柔軟潔白細膩的沙質著稱， 適合散步踏浪與欣賞海灣日落</p>`)
      assert.equal(repeated.length, 1)
      assert.ok(repeated[0].includes('重複了「甲沙灘」'))

      assert.deepEqual(await check(''), [])
      assert.deepEqual(await check('<p>請自付船夫小費，每位越盾20,000元。</p>'), [])
      const long = await check(`<p>${'這一團的票券規定說明'.repeat(25)}</p>`)
      assert.equal(long.length, 1)
      assert.ok(long[0].includes('250 字'))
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

  it('marks published trips as ended by date and lists them after open ones', async () => {
    const { sqlite, cleanup } = openTempDb()
    try {
      sqlite.exec(LOCAL_SCHEMA_SQL)
      const db = drizzle(sqlite, { schema })
      sqlite.exec(`
        INSERT INTO trips (id, slug, title, summary, days, status) VALUES
          (1, 'ended', '全部出發', '', 1, 'published'), (2, 'mixed', '還有一團', '', 1, 'published'),
          (3, 'no-dates', '沒有日期', '', 1, 'published'), (4, 'draft', '草稿', '', 1, 'draft');
        INSERT INTO batches (trip_id, departure_date, return_date) VALUES
          (1, '2020-01-01', '2020-01-05'), (1, '2021-01-01', '2021-01-05'),
          (2, '2020-01-01', '2020-01-05'), (2, '2099-01-01', '2099-01-05')`)
      const list = await listPublishedTrips(db)
      assert.deepEqual(list.map(t => [t.slug, t.isEnded]), [['mixed', false], ['no-dates', false], ['ended', true]])

      sqlite.exec(`INSERT INTO batches (trip_id, departure_date, return_date) VALUES (1, '2099-02-01', '2099-02-05')`)
      assert.equal((await listPublishedTrips(db)).every(t => !t.isEnded), true)
    } finally {
      cleanup()
    }
  })
})
