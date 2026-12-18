import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { drizzle as drizzleSqlite } from 'drizzle-orm/better-sqlite3'
import { drizzle as drizzleD1, type DrizzleD1Database } from 'drizzle-orm/d1'
import type { H3Event } from 'h3'
import * as schema from '../database/schema'
import { getCloudflareBindings } from './cloudflare'
import { LOCAL_SCHEMA_SQL } from '../lib/db/schema'
import { applyLocalColumnMigrations } from '../lib/db/local-migrations'

// D1 的 drizzle client 是 async 介面（.all()/.get()/.run() 回傳 Promise），
// better-sqlite3 的是 sync 介面。專案裡所有地方都用 await 呼叫，在 sync driver 上
// await 一個非 Promise 值等同直接取值，執行結果一樣正確；這裡把回傳型別統一標成
// D1（async）的型別，純粹是為了讓 TypeScript 能在雙 driver 情境下正常做型別推導。
export type DB = DrizzleD1Database<typeof schema>

export function isCloudflareWorker() {
  return typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers'
}

// 只有本機 `nuxt dev` / `nuxt build` (Node) 才會走到這裡；部署到 Cloudflare Worker 時
// 一定會有 D1 binding，這段本機專用的程式碼永遠不會被呼叫到。
let localSqlite: import('better-sqlite3').Database | undefined
let localDb: ReturnType<typeof drizzleSqlite> | undefined

function getLocalSqlite() {
  if (!localSqlite) {
    mkdirSync('.data', { recursive: true })
    const sqlite = new Database('.data/dev.sqlite')
    sqlite.pragma('journal_mode = WAL')
    sqlite.pragma('foreign_keys = ON')
    localSqlite = sqlite
  }
  return localSqlite
}

function getLocalDb() {
  if (!localDb) {
    localDb = drizzleSqlite(getLocalSqlite(), { schema })
  }
  return localDb
}

export function getDB(event?: H3Event): DB {
  const d1 = getCloudflareBindings(event)?.DB
  if (d1) return drizzleD1(d1, { schema })
  return getLocalDb() as unknown as DB
}

export function ensureSchema() {
  const sqlite = getLocalSqlite()
  sqlite.exec(LOCAL_SCHEMA_SQL)
  applyLocalColumnMigrations(sqlite)
}
