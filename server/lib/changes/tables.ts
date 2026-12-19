import { eq, getTableColumns, inArray } from 'drizzle-orm'
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core'
import type { DB } from '../../utils/db'
import {
  batches, contactSubmissions, contentBlocks, contentSnippets, destinations, heroContent, heroImages, media,
  mediaDestinations, mediaSpots, spots, tags, tripDestinations, tripImages, tripImports, trips, tripSpots, tripTags
} from '../../database/schema'

export type Row = Record<string, unknown>

interface TrackedTable {
  table: SQLiteTable
  /** 用哪些欄位認出同一列；關聯表沒有 id，用兩個外鍵合起來認 */
  key: string[]
  /** 外鍵欄位 → 指向哪張表 */
  refs?: Record<string, TableName>
  /** 不能重複的欄位，復原時要先確認沒有被別人用掉 */
  unique?: string[]
  /** 只追蹤這些欄位（內容很大，或含有客人個資的表） */
  only?: string[]
}

/** 追蹤的資料表。順序是「被參照的在前」：復原時照這個順序補回、反過來刪除，才不會違反外鍵。 */
export const TRACKED = {
  media: { table: media, key: ['id'], only: ['id', 'url'] },
  tags: { table: tags, key: ['id'], unique: ['slug', 'name'] },
  contentSnippets: { table: contentSnippets, key: ['id'] },
  destinations: { table: destinations, key: ['id'], refs: { parentId: 'destinations', coverMediaId: 'media' }, unique: ['slug'] },
  spots: { table: spots, key: ['id'], refs: { destinationId: 'destinations', coverMediaId: 'media' }, unique: ['slug'] },
  trips: { table: trips, key: ['id'], unique: ['slug'] },
  tripDestinations: { table: tripDestinations, key: ['tripId', 'destinationId'], refs: { tripId: 'trips', destinationId: 'destinations' } },
  tripSpots: { table: tripSpots, key: ['tripId', 'spotId'], refs: { tripId: 'trips', spotId: 'spots' } },
  tripTags: { table: tripTags, key: ['tripId', 'tagId'], refs: { tripId: 'trips', tagId: 'tags' } },
  tripImages: { table: tripImages, key: ['id'], refs: { tripId: 'trips', mediaId: 'media' } },
  batches: { table: batches, key: ['id'], refs: { tripId: 'trips' } },
  contentBlocks: { table: contentBlocks, key: ['id'], refs: { tripId: 'trips', snippetId: 'contentSnippets' } },
  heroContent: { table: heroContent, key: ['id'], refs: { ogMediaId: 'media' } },
  heroImages: { table: heroImages, key: ['id'], refs: { mediaId: 'media' } },
  mediaDestinations: { table: mediaDestinations, key: ['mediaId', 'destinationId'], refs: { mediaId: 'media', destinationId: 'destinations' } },
  mediaSpots: { table: mediaSpots, key: ['mediaId', 'spotId'], refs: { mediaId: 'media', spotId: 'spots' } },
  tripImports: { table: tripImports, key: ['id'], refs: { tripId: 'trips' }, only: ['id', 'tripId'] },
  contactSubmissions: { table: contactSubmissions, key: ['id'], refs: { interestedTripId: 'trips' }, only: ['id', 'interestedTripId'] }
} as const satisfies Record<string, Omit<TrackedTable, 'refs'> & { refs?: Record<string, string> }>

export type TableName =
  | 'media' | 'tags' | 'contentSnippets' | 'destinations' | 'spots' | 'trips' | 'tripDestinations' | 'tripSpots'
  | 'tripTags' | 'tripImages' | 'batches' | 'contentBlocks' | 'heroContent' | 'heroImages' | 'mediaDestinations'
  | 'mediaSpots' | 'tripImports' | 'contactSubmissions'

export const TABLE_NAMES = Object.keys(TRACKED) as TableName[]
export const tracked = (name: TableName): TrackedTable => TRACKED[name] as TrackedTable

/** 每次儲存都會變、但不算「改了什麼」的欄位 */
export const IGNORED_COLUMNS = new Set(['updatedAt'])

/** 要比對的範圍：整張表，或某個欄位等於某個值的那幾列 */
export type ScopeFilter = 'all' | [column: string, value: number]
export type TableScope = Partial<Record<TableName, ScopeFilter>>

export type Snapshot = Map<TableName, Map<string, Row>>

export function column(name: TableName, key: string): SQLiteColumn {
  return getTableColumns(tracked(name).table)[key] as SQLiteColumn
}

export const rowKey = (name: TableName, row: Row) => tracked(name).key.map(k => String(row[k])).join(':')

function selectTracked(db: DB, name: TableName) {
  const { table, only } = tracked(name)
  const fields = only ? Object.fromEntries(only.map(k => [k, column(name, k)])) : getTableColumns(table)
  return db.select(fields as Record<string, SQLiteColumn>).from(table)
}

export async function takeSnapshot(db: DB, scope: TableScope): Promise<Snapshot> {
  const entries = Object.entries(scope) as [TableName, ScopeFilter][]
  const loaded = await Promise.all(entries.map(async ([name, filter]) => {
    const query = selectTracked(db, name)
    const rows = await (filter === 'all' ? query.all() : query.where(eq(column(name, filter[0]), filter[1])).all()) as Row[]
    return [name, new Map(rows.map(r => [rowKey(name, r), r]))] as const
  }))
  return new Map(loaded)
}

/** D1 一個查詢最多 100 個參數 */
const ID_CHUNK = 90

/**
 * 修改後的快照。範圍是用欄位篩選的（例如「關聯到這個行程的客人諮詢」），外鍵被 SET NULL 之後
 * 那一列就篩不到了，看起來會像被刪除；所以篩不到的列要再用 id 查一次，確認是真的不見了。
 */
export async function takeSnapshotAfter(db: DB, scope: TableScope, before: Snapshot): Promise<Snapshot> {
  const after = await takeSnapshot(db, scope)
  await Promise.all([...before].map(async ([name, rows]) => {
    if (scope[name] === 'all' || tracked(name).key.join() !== 'id') return
    const now = after.get(name)!
    const missing = [...rows.values()].filter(r => !now.has(rowKey(name, r))).map(r => r.id as number)
    for (let i = 0; i < missing.length; i += ID_CHUNK) {
      const found = await selectTracked(db, name).where(inArray(column(name, 'id'), missing.slice(i, i + ID_CHUNK))).all() as Row[]
      for (const r of found) now.set(rowKey(name, r), r)
    }
  }))
  return after
}

/** 一個行程底下的所有資料 */
export function tripTables(tripId: number): TableScope {
  return {
    trips: ['id', tripId],
    tripDestinations: ['tripId', tripId],
    tripSpots: ['tripId', tripId],
    tripTags: ['tripId', tripId],
    tripImages: ['tripId', tripId],
    batches: ['tripId', tripId],
    contentBlocks: ['tripId', tripId]
  }
}
