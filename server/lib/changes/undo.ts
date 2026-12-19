import { and, asc, eq, inArray, type SQL } from 'drizzle-orm'
import type { DB } from '../../utils/db'
import { changeLog } from '../../database/schema'
import { changeId, invertChanges, mergeChanges, type Change } from './diff'
import type { ChangeMeta } from './log'
import { IGNORED_COLUMNS, TABLE_NAMES, column, takeSnapshot, tracked, type Row, type Snapshot, type TableName, type TableScope } from './tables'

const NAMES: Record<TableName, string> = {
  media: '圖片', tags: '主題標籤', contentSnippets: '內容範本', destinations: '目的地', spots: '景點', trips: '行程',
  tripDestinations: '行程的地點', tripSpots: '行程的景點', tripTags: '行程的主題標籤', tripImages: '行程的圖片', batches: '梯次',
  contentBlocks: '內容區塊', heroContent: '首頁標題', heroImages: '頁面大圖', mediaDestinations: '圖片的地點',
  mediaSpots: '圖片的景點', tripImports: '匯入紀錄', contactSubmissions: '客人諮詢'
}

function label(table: TableName, key: string, row?: Row | null) {
  const name = row?.title ?? row?.name ?? row?.departureDate
  return `${NAMES[table]}${name ? `「${name}」` : ` #${key}`}`
}

/** 內文 JSON 裡用到的景點 id（每日行程的 spotIds 與景點小卡） */
function spotIdsInBlock(data: unknown): number[] {
  try {
    const items = (JSON.parse(String(data)) as { items?: { spotIds?: number[], spotId?: number }[] }).items ?? []
    return items.flatMap(i => [...(i.spotIds ?? []), ...(i.spotId ? [i.spotId] : [])])
  } catch {
    return []
  }
}

/**
 * 找出不能直接復原的原因。`undo` 是要套用的變化（已經反過來）：before 是現在應該有的樣子，after 是要變回的樣子。
 * 只要有一項對不上就整個不做，不會只復原一半，也不會蓋掉後來的修改。
 */
export function findConflicts(undo: Change[], now: Snapshot): string[] {
  const conflicts = new Set<string>()
  const removing = new Set(undo.filter(c => !c.after).map(changeId))
  const restoring = new Set(undo.filter(c => !c.before).map(changeId))
  const touched = new Map(undo.map(c => [changeId(c), c]))
  const rows = (t: TableName) => now.get(t) ?? new Map<string, Row>()

  for (const c of undo) {
    const { refs = {}, unique = [] } = tracked(c.table)
    const current = rows(c.table).get(c.key)

    if (c.before && !current) {
      conflicts.add(`${label(c.table, c.key, c.before)}之後已經被刪除`)
      continue
    }
    if (c.before && Object.entries(c.before).some(([k, v]) => !IGNORED_COLUMNS.has(k) && current![k] !== v)) {
      conflicts.add(`${label(c.table, c.key, current)}之後又被修改過`)
      continue
    }
    if (!c.before && current) conflicts.add(`${label(c.table, c.key, current)}已經存在`)

    if (c.after) {
      for (const [col, target] of Object.entries(refs)) {
        const id = c.after[col]
        if (id === null || id === undefined) continue
        const ref = `${target}/${id}`
        if (removing.has(ref) || (!rows(target).has(String(id)) && !restoring.has(ref))) {
          conflicts.add(`${label(c.table, c.key, c.after)}用到的${label(target, String(id))}已經不存在`)
        }
      }
      for (const col of unique) {
        if (c.after[col] === undefined) continue
        const other = [...rows(c.table)].find(([key, r]) => key !== c.key && r[col] === c.after![col])
        if (other) conflicts.add(`「${c.after[col]}」已經被${label(c.table, other[0], other[1])}使用`)
      }
    } else {
      // 要刪掉的東西如果後來又被別處用到，刪了會連帶影響那些內容
      for (const t of TABLE_NAMES) {
        for (const [col, target] of Object.entries(tracked(t).refs ?? {})) {
          if (target !== c.table) continue
          for (const [key, r] of rows(t)) {
            if (String(r[col]) !== c.key) continue
            const id = `${t}/${key}`
            const change = touched.get(id)
            if (removing.has(id) || (change?.after && col in change.after)) continue
            conflicts.add(`${label(c.table, c.key, c.before)}之後又被${label(t, key, r)}使用`)
          }
        }
      }
      if (c.table === 'spots') {
        for (const t of ['contentBlocks', 'contentSnippets'] as const) {
          for (const [key, r] of rows(t)) {
            const data = touched.get(`${t}/${key}`)?.after?.data ?? r.data
            if (!removing.has(`${t}/${key}`) && spotIdsInBlock(data).includes(Number(c.key))) {
              conflicts.add(`${label('spots', c.key, c.before)}之後又被${label(t, key)}使用`)
            }
          }
        }
      }
    }
  }
  return [...conflicts]
}

export interface UndoPlan {
  operationId: string
  summary: string[]
  changes: Change[]
  conflicts: string[]
  undoOf: string | null
}

/** 讀出一次操作並檢查現在能不能復原。找不到或已經復原過會丟 404／409 */
export async function planUndo(db: DB, operationId: string): Promise<UndoPlan> {
  const rows = await db.select().from(changeLog).where(eq(changeLog.operationId, operationId)).orderBy(asc(changeLog.id)).all()
  if (!rows.length) throw createError({ statusCode: 404, statusMessage: '找不到這筆修改紀錄' })
  if (rows.some(r => r.undoneAt)) throw createError({ statusCode: 409, statusMessage: '這次修改已經復原過了' })
  const summary = [...new Set(rows.flatMap(r => JSON.parse(r.summary) as string[]))]
  if (rows.some(r => !r.undoable)) {
    throw createError({ statusCode: 409, statusMessage: '這次修改不能復原（圖片檔案已經刪除，或內容太大沒有留存）' })
  }

  const changes = invertChanges(mergeChanges(rows.map(r => JSON.parse(r.changes) as Change[])))
  const everything = Object.fromEntries(TABLE_NAMES.map(t => [t, 'all'])) as TableScope
  return { operationId, summary, changes, conflicts: findConflicts(changes, await takeSnapshot(db, everything)), undoOf: rows[0]!.undoOf }
}

type Statement = (conn: DB) => { run: () => unknown }

/** 全部成功或全部不做 */
async function runAtomically(db: DB, statements: Statement[]) {
  if (typeof (db as { batch?: unknown }).batch === 'function') {
    const queries = statements.map(s => s(db)) as unknown as Parameters<DB['batch']>[0]
    await db.batch(queries)
    return
  }
  // 本機的 better-sqlite3 是同步的，transaction 裡不能 await
  const local = db as unknown as { transaction: (fn: (tx: DB) => void) => void }
  local.transaction(tx => statements.forEach(s => s(tx).run()))
}

export async function applyUndo(db: DB, plan: UndoPlan, meta: ChangeMeta) {
  const order = new Map(TABLE_NAMES.map((t, i) => [t, i]))
  // 國家要先於城市，所以同一張表裡沒有上層的先補
  const depth = (c: Change) => order.get(c.table)! * 2 + ((c.after ?? c.before)?.parentId ? 1 : 0)
  const byDepth = (a: Change, b: Change) => depth(a) - depth(b)
  const where = (c: Change) => {
    const parts = c.key.split(':')
    return and(...tracked(c.table).key.map((k, i): SQL => eq(column(c.table, k), Number(parts[i]))))
  }
  const now = new Date().toISOString()
  const touch = (t: TableName) => (t === 'trips' || t === 'heroContent' ? { updatedAt: now } : {})

  const statements: Statement[] = [
    ...plan.changes.filter(c => !c.before).sort(byDepth)
      .map((c): Statement => conn => conn.insert(tracked(c.table).table).values(c.after!)),
    ...plan.changes.filter(c => c.before && c.after)
      .map((c): Statement => conn => conn.update(tracked(c.table).table).set({ ...c.after, ...touch(c.table) }).where(where(c))),
    ...plan.changes.filter(c => !c.after).sort((a, b) => byDepth(b, a))
      .map((c): Statement => conn => conn.delete(tracked(c.table).table).where(where(c))),
    conn => conn.update(changeLog).set({ undoneAt: now }).where(eq(changeLog.operationId, plan.operationId)),
    // 復原「復原」等於重做，原本那次就又能再復原一次
    ...(plan.undoOf ? [((conn: DB) => conn.update(changeLog).set({ undoneAt: null }).where(inArray(changeLog.operationId, [plan.undoOf!]))) as Statement] : []),
    conn => conn.insert(changeLog).values({
      ...meta,
      summary: JSON.stringify(plan.summary.map(s => s.startsWith('復原：') ? `重做：${s.slice(3)}` : `復原：${s.replace(/^重做：/, '')}`)),
      changes: JSON.stringify(plan.changes),
      undoOf: plan.operationId
    })
  ]
  await runAtomically(db, statements)
}
