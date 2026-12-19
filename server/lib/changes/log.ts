import { desc, lt, sql } from 'drizzle-orm'
import type { DB } from '../../utils/db'
import { changeLog } from '../../database/schema'
import { describeChanges } from './describe'
import type { Change } from './diff'
import type { Snapshot } from './tables'

/** 只保留最近這麼多筆，資料庫才不會無止盡長大 */
const KEEP = 1000
/** D1 單列上限 2 MB，留一點餘裕 */
const MAX_BYTES = 1_800_000

export interface ChangeMeta {
  operationId: string
  source: 'mcp' | 'admin'
  action: string | null
}

export async function recordChanges(db: DB, meta: ChangeMeta, changes: Change[], before: Snapshot, after: Snapshot) {
  if (!changes.length) return
  const json = JSON.stringify(changes)
  const tooBig = new TextEncoder().encode(json).length > MAX_BYTES
  // 圖片檔案會從儲存空間真的刪掉，資料列補回來也沒有圖
  const fileDeleted = changes.some(c => c.table === 'media' && !c.after)

  const row = await db.insert(changeLog).values({
    ...meta,
    summary: JSON.stringify(await describeChanges(db, changes, before, after)),
    changes: tooBig ? '[]' : json,
    undoable: !tooBig && !fileDeleted
  }).returning({ id: changeLog.id }).get()
  if (row.id > KEEP) await db.delete(changeLog).where(lt(changeLog.id, row.id - KEEP)).run()
}

export interface Operation {
  operationId: string
  source: 'mcp' | 'admin'
  action: string | null
  summary: string[]
  undoable: boolean
  undoneAt: string | null
  /** 有值代表這次操作本身是在復原另一次操作 */
  undoOf: string | null
  createdAt: string
}

/** 一次操作可能寫了很多筆（例如批次調價），列出時合併成一項，新的在前 */
export async function listOperations(db: DB, { limit = 30, before }: { limit?: number, before?: number } = {}) {
  const rows = await db.select({
    id: changeLog.id, operationId: changeLog.operationId, source: changeLog.source, action: changeLog.action,
    summary: changeLog.summary, undoable: changeLog.undoable, undoOf: changeLog.undoOf, undoneAt: changeLog.undoneAt, createdAt: changeLog.createdAt
  }).from(changeLog).where(before ? lt(changeLog.id, before) : sql`1 = 1`).orderBy(desc(changeLog.id)).limit(300).all()

  const groups = new Map<string, typeof rows>()
  for (const r of rows) groups.set(r.operationId, [...(groups.get(r.operationId) ?? []), r])
  const page = [...groups.values()].slice(0, limit)
  const operations: Operation[] = page.map((g) => {
    const steps = g.toReversed()
    return {
      operationId: g[0]!.operationId,
      source: g[0]!.source,
      action: g[0]!.action,
      summary: [...new Set(steps.flatMap(s => JSON.parse(s.summary) as string[]))],
      undoable: g.every(s => s.undoable),
      undoneAt: g[0]!.undoneAt,
      undoOf: g[0]!.undoOf,
      createdAt: steps[0]!.createdAt
    }
  })
  const oldest = page.at(-1)?.at(-1)?.id
  const hasMore = groups.size > limit || rows.length === 300
  return { operations, nextBefore: hasMore && oldest ? oldest : null }
}
