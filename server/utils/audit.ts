import type { EventHandlerRequest, H3Event } from 'h3'
import { getDB } from './db'
import { diffSnapshots } from '../lib/changes/diff'
import { recordChanges, type ChangeMeta } from '../lib/changes/log'
import { takeSnapshot, takeSnapshotAfter, tripTables, type TableScope } from '../lib/changes/tables'

export { tripTables }

export interface AuditScope {
  /** 這支 API 可能動到哪些資料。只列需要的範圍，不要整個資料庫都比對 */
  tables: TableScope
  /** 會新建行程的 API：從回傳值找出新行程的 id，把它底下的資料一起記下來 */
  createdTripId?: (result: unknown) => number | undefined
}

/** 誰改的、屬於哪一次操作。MCP 會帶標頭，後台頁面沒有 */
export function changeMeta(event: H3Event): ChangeMeta {
  const operationId = getRequestHeader(event, 'x-change-operation')
  const action = getRequestHeader(event, 'x-change-action')
  return {
    operationId: operationId && /^[\w-]{8,64}$/.test(operationId) ? operationId : crypto.randomUUID(),
    source: getRequestHeader(event, 'x-change-source') === 'mcp' ? 'mcp' : 'admin',
    action: action ? decodeURIComponent(action).slice(0, 60) : null
  }
}

/**
 * 會寫入資料的後台 API 都要用這個取代 defineEventHandler：執行前後各讀一次資料，
 * 把差異存進 change_log，之後可以查看與復原。
 *
 * 不需要各支 API 自己描述改了什麼，連帶刪除（ON DELETE CASCADE）的資料也會記到。
 */
export function defineAuditedHandler<T>(
  scopeOf: (event: H3Event) => AuditScope,
  handler: (event: H3Event<EventHandlerRequest>) => Promise<T>
) {
  return defineEventHandler(async (event) => {
    const scope = scopeOf(event)
    const db = getDB(event)
    const before = await takeSnapshot(db, scope.tables)

    const record = async (result?: T) => {
      try {
        const after = await takeSnapshotAfter(db, scope.tables, before)
        const tripId = result === undefined ? undefined : scope.createdTripId?.(result)
        if (tripId) {
          for (const [table, rows] of await takeSnapshot(db, tripTables(tripId))) after.set(table, rows)
        }
        await recordChanges(db, changeMeta(event), diffSnapshots(before, after), before, after)
      } catch (e) {
        // 紀錄失敗不能讓已經完成的修改看起來像失敗
        console.error('[change-log] 寫入修改紀錄失敗', e)
      }
    }

    let result: T
    try {
      result = await handler(event)
    } catch (e) {
      // 中途失敗時可能已經寫了一部分，一樣要留下紀錄
      await record()
      throw e
    }
    await record(result)
    return result
  })
}
