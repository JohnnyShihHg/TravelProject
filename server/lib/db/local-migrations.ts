import type { Database } from 'better-sqlite3'

// CREATE TABLE IF NOT EXISTS 不會替既有資料表補上新欄位，所以之後加的欄位要在這裡補一次。
// 正式環境（D1）走 server/database/migrations 的 SQL 檔，兩邊要保持一致。
function addColumnIfMissing(
  sqlite: Database,
  table: string,
  column: string,
  definition: string
) {
  const columns = sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
  if (!columns.some(c => c.name === column)) {
    sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
  }
}

// 對應 migrations/0003：把舊的 tags（category=location/attraction/type）拆成
// destinations / spots / tags。既有的本機 dev.sqlite 會就地升級，不需要刪掉 .data/ 重來。
function migrateLegacyTagsSchema(sqlite: Database) {
  const tagColumns = sqlite.prepare('PRAGMA table_info(tags)').all() as { name: string }[]
  if (!tagColumns.some(c => c.name === 'category')) return // 已經是新結構

  const destSlugs: Record<string, { slug: string, type: 'country' | 'city', parent?: string, domestic?: boolean }> = {
    日本: { slug: 'japan', type: 'country' },
    韓國: { slug: 'korea', type: 'country' },
    台灣: { slug: 'taiwan', type: 'country', domestic: true },
    東京: { slug: 'tokyo', type: 'city', parent: '日本' },
    京都: { slug: 'kyoto', type: 'city', parent: '日本' },
    北海道: { slug: 'hokkaido', type: 'city', parent: '日本' }
  }
  const spotSlugs: Record<string, { slug: string, destination?: string }> = {
    富士山: { slug: 'mount-fuji', destination: '日本' }, // 實際不在東京都內
    清水寺: { slug: 'kiyomizu-dera', destination: '京都' },
    101: { slug: 'taipei-101', destination: '台灣' }
  }
  const tagSlugs: Record<string, string> = {
    賞花: 'cherry-blossom',
    賞楓: 'autumn-leaves',
    美食: 'food',
    親子: 'family',
    深度旅遊: 'in-depth',
    溫泉: 'onsen'
  }

  const legacyTags = sqlite.prepare('SELECT id, name, category FROM tags').all() as
    { id: number, name: string, category: string }[]

  // 刻意不關閉 foreign_keys：本機要跟 D1 的行為完全一致，才不會出現
  // 「本機正常、上線資料被 cascade 清掉」。下面的重建順序不依賴任何 pragma。
  const run = sqlite.transaction(() => {
    // 國家先建，城市的 parent_id 才有得指
    for (const pass of ['country', 'city'] as const) {
      for (const t of legacyTags.filter(t => t.category === 'location')) {
        const d = destSlugs[t.name]
        if (!d || d.type !== pass) continue
        const parentId = d.parent
          ? (sqlite.prepare('SELECT id FROM destinations WHERE slug = ?')
              .get(destSlugs[d.parent]!.slug) as { id: number } | undefined)?.id ?? null
          : null
        sqlite.prepare(
          'INSERT OR IGNORE INTO destinations (slug, name, type, parent_id, is_domestic) VALUES (?, ?, ?, ?, ?)'
        ).run(d.slug, t.name, d.type, parentId, d.domestic ? 1 : 0)
      }
    }

    for (const t of legacyTags.filter(t => t.category === 'attraction')) {
      const s = spotSlugs[t.name]
      if (!s) continue
      const destId = s.destination
        ? (sqlite.prepare('SELECT id FROM destinations WHERE slug = ?')
            .get(destSlugs[s.destination]!.slug) as { id: number } | undefined)?.id ?? null
        : null
      sqlite.prepare('INSERT OR IGNORE INTO spots (slug, name, destination_id) VALUES (?, ?, ?)')
        .run(s.slug, t.name, destId)
    }

    sqlite.exec(`
      INSERT INTO trip_destinations (trip_id, destination_id, is_primary)
      SELECT tt.trip_id, d.id, 0 FROM trip_tags tt
      JOIN tags t ON t.id = tt.tag_id AND t.category = 'location'
      JOIN destinations d ON d.name = t.name;

      UPDATE trip_destinations SET is_primary = 1
      WHERE destination_id IN (SELECT id FROM destinations WHERE type = 'city');

      UPDATE trip_destinations SET is_primary = 1
      WHERE destination_id IN (SELECT id FROM destinations WHERE type = 'country')
        AND trip_id NOT IN (
          SELECT td.trip_id FROM trip_destinations td
          JOIN destinations d ON d.id = td.destination_id WHERE d.type = 'city'
        );

      INSERT INTO trip_spots (trip_id, spot_id)
      SELECT tt.trip_id, s.id FROM trip_tags tt
      JOIN tags t ON t.id = tt.tag_id AND t.category = 'attraction'
      JOIN spots s ON s.name = t.name;
    `)

    // 重建 tags：移除 category、加上 slug，保留原 id。
    // ⚠️ 順序與 migrations/0003 的第 5 節必須完全一致：trip_tags.tag_id 是
    // ON DELETE CASCADE，必須先把要保留的資料搬到沒有外鍵的暫存表、先卸掉 trip_tags。
    sqlite.exec(`
      CREATE TABLE trip_tags_backup (
        trip_id INTEGER NOT NULL,
        tag_id INTEGER NOT NULL
      );

      INSERT INTO trip_tags_backup (trip_id, tag_id)
      SELECT tt.trip_id, tt.tag_id FROM trip_tags tt
      JOIN tags t ON t.id = tt.tag_id
      WHERE t.category = 'type';

      DROP TABLE trip_tags;

      CREATE TABLE tags_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL UNIQUE
      );
    `)
    for (const t of legacyTags.filter(t => t.category === 'type')) {
      sqlite.prepare('INSERT INTO tags_new (id, slug, name) VALUES (?, ?, ?)')
        .run(t.id, tagSlugs[t.name] ?? `tag-${t.id}`, t.name)
    }
    sqlite.exec(`
      DROP TABLE tags;
      ALTER TABLE tags_new RENAME TO tags;

      CREATE TABLE trip_tags (
        trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE
      );

      INSERT INTO trip_tags (trip_id, tag_id)
      SELECT trip_id, tag_id FROM trip_tags_backup;

      DROP TABLE trip_tags_backup;
    `)
  })
  run()
}

// 對應 migrations/0004：media.category（自由文字地名）改成 media_destinations 關聯。
// 用 DROP COLUMN 而不是重建 media 表 —— 重建會踩到 trip_images 的 cascade 陷阱。
function migrateLegacyMediaCategory(sqlite: Database) {
  const columns = sqlite.prepare('PRAGMA table_info(media)').all() as { name: string }[]
  if (!columns.some(c => c.name === 'category')) return

  const run = sqlite.transaction(() => {
    sqlite.exec(`
      INSERT INTO media_destinations (media_id, destination_id)
      SELECT m.id, d.id FROM media m
      JOIN destinations d ON d.name = m.category
      WHERE m.category IS NOT NULL AND m.category <> '';

      ALTER TABLE media DROP COLUMN category;
    `)
  })
  run()
}

// 對應 migrations/0006：hero_content.image_url（單張自由文字網址）改成 hero_images 關聯。
function migrateLegacyHeroImage(sqlite: Database) {
  const columns = sqlite.prepare('PRAGMA table_info(hero_content)').all() as { name: string }[]
  if (!columns.some(c => c.name === 'image_url')) return

  const run = sqlite.transaction(() => {
    sqlite.exec(`
      INSERT INTO hero_images (page, media_id, sort_order)
      SELECT 'home', m.id, 0 FROM hero_content h JOIN media m ON m.url = h.image_url;

      ALTER TABLE hero_content DROP COLUMN image_url;
    `)
  })
  run()
}

// 對應 migrations/0008：hero_content 的標題＋副標合併成單一 title 欄位。
function migrateLegacyHeroSubtitle(sqlite: Database) {
  const columns = sqlite.prepare('PRAGMA table_info(hero_content)').all() as { name: string }[]
  if (!columns.some(c => c.name === 'subtitle')) return

  const run = sqlite.transaction(() => {
    sqlite.exec(`
      UPDATE hero_content
      SET title = subtitle
      WHERE subtitle IS NOT NULL AND TRIM(subtitle) <> '';

      ALTER TABLE hero_content DROP COLUMN subtitle;
    `)
  })
  run()
}

export function applyLocalColumnMigrations(sqlite: Database) {
  addColumnIfMissing(sqlite, 'trips', 'badge', 'TEXT')
  addColumnIfMissing(sqlite, 'trips', 'seo_title', 'TEXT')
  addColumnIfMissing(sqlite, 'trips', 'seo_description', 'TEXT')
  addColumnIfMissing(sqlite, 'batches', 'price_from', 'INTEGER')
  addColumnIfMissing(sqlite, 'content_snippets', 'mode', 'TEXT NOT NULL DEFAULT \'copy\'')
  addColumnIfMissing(
    sqlite, 'content_blocks', 'snippet_id',
    'INTEGER REFERENCES content_snippets(id) ON DELETE SET NULL'
  )
  // 對應 migrations/0007：首頁專用 og:image
  addColumnIfMissing(
    sqlite, 'hero_content', 'og_media_id',
    'INTEGER REFERENCES media(id) ON DELETE SET NULL'
  )
  // 對應 migrations/0005：既有留言視為已讀，避免功能上線時湧出一堆假的待辦
  const contactCols = sqlite.prepare('PRAGMA table_info(contact_submissions)').all() as { name: string }[]
  if (!contactCols.some(c => c.name === 'is_read')) {
    sqlite.exec('ALTER TABLE contact_submissions ADD COLUMN is_read INTEGER NOT NULL DEFAULT 0')
    sqlite.exec('UPDATE contact_submissions SET is_read = 1')
  }
  migrateLegacyTagsSchema(sqlite)
  migrateLegacyMediaCategory(sqlite)
  migrateLegacyHeroImage(sqlite)
  migrateLegacyHeroSubtitle(sqlite)
}
