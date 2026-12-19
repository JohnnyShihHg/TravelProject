import { IGNORED_COLUMNS, type Row, type Snapshot, type TableName } from './tables'

/**
 * 一列資料的變化。before 是 null 代表新增，after 是 null 代表刪除（兩者都存整列）；
 * 修改時兩邊都只存有變的欄位，這樣別人之後改了同一列的其他欄位也不會互相卡住。
 */
export interface Change {
  table: TableName
  key: string
  before: Row | null
  after: Row | null
}

export const changeId = (c: Pick<Change, 'table' | 'key'>) => `${c.table}/${c.key}`

function changedColumns(before: Row, after: Row) {
  return Object.keys(after).filter(k => !IGNORED_COLUMNS.has(k) && before[k] !== after[k])
}

const pick = (row: Row, keys: string[]) => Object.fromEntries(keys.map(k => [k, row[k]]))

export function diffSnapshots(before: Snapshot, after: Snapshot): Change[] {
  const changes: Change[] = []
  for (const table of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(table) ?? new Map<string, Row>()
    const now = after.get(table) ?? new Map<string, Row>()
    for (const [key, row] of old) {
      const current = now.get(key)
      if (!current) {
        changes.push({ table, key, before: row, after: null })
        continue
      }
      const columns = changedColumns(row, current)
      if (columns.length) changes.push({ table, key, before: pick(row, columns), after: pick(current, columns) })
    }
    for (const [key, row] of now) {
      if (!old.has(key)) changes.push({ table, key, before: null, after: row })
    }
  }
  return changes
}

/** 把同一次操作裡的多筆紀錄（依時間順序）合併成「一開始 → 最後」 */
export function mergeChanges(steps: Change[][]): Change[] {
  const merged = new Map<string, Change>()
  for (const next of steps.flat()) {
    const id = changeId(next)
    const prev = merged.get(id)
    if (!prev) {
      merged.set(id, next)
      continue
    }
    merged.delete(id)
    if (!prev.before && !next.after) continue // 新增後又刪掉，等於沒發生
    if (!prev.before) {
      merged.set(id, { ...next, before: null, after: { ...prev.after, ...next.after } })
    } else if (!next.after) {
      merged.set(id, { ...next, before: { ...next.before, ...prev.before }, after: null })
    } else {
      // 修改後再修改；或刪掉後又以同樣的鍵加回來（此時兩邊都是整列）
      const before = { ...next.before, ...prev.before }
      const after = { ...prev.after, ...next.after }
      const columns = changedColumns(before, after)
      if (columns.length) merged.set(id, { ...next, before: pick(before, columns), after: pick(after, columns) })
    }
  }
  return [...merged.values()]
}

export const invertChanges = (changes: Change[]): Change[] =>
  changes.map(c => ({ ...c, before: c.after, after: c.before }))
