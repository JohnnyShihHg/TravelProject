import { getDB } from '../../../utils/db'
import { listOperations } from '../../../lib/changes/log'

// 修改紀錄，新的在前。?before= 帶上一頁回傳的 nextBefore 可以往前翻
export default defineEventHandler((event) => {
  const query = getQuery(event)
  const limit = Math.min(Math.max(Number(query.limit) || 30, 1), 100)
  const before = Number(query.before)
  return listOperations(getDB(event), { limit, before: Number.isInteger(before) && before > 0 ? before : undefined })
})
