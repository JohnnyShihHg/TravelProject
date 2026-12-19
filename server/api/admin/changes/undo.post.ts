import { getDB } from '../../../utils/db'
import { changeMeta } from '../../../utils/audit'
import { applyUndo, planUndo } from '../../../lib/changes/undo'

interface UndoBody {
  operationId?: string
  /** true 只檢查能不能復原，不實際執行 */
  dryRun?: boolean
}

// 不用 defineAuditedHandler：復原會在同一個交易裡自己寫下紀錄
export default defineEventHandler(async (event) => {
  const body = (await readBody<UndoBody>(event)) ?? {}
  if (typeof body.operationId !== 'string' || !body.operationId) {
    throw createError({ statusCode: 400, statusMessage: '缺少 operationId' })
  }
  const db = getDB(event)
  const plan = await planUndo(db, body.operationId)
  const result = { operationId: plan.operationId, summary: plan.summary, conflicts: plan.conflicts }
  if (body.dryRun) return { ok: !plan.conflicts.length, dryRun: true, ...result }
  if (plan.conflicts.length) {
    throw createError({ statusCode: 409, statusMessage: `不能復原，因為：${plan.conflicts.slice(0, 5).join('；')}`, data: result })
  }
  await applyUndo(db, plan, changeMeta(event))
  return { ok: true, dryRun: false, ...result }
})
