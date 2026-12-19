import { eq } from 'drizzle-orm'
import { getDB } from '../../../utils/db'
import { defineAuditedHandler } from '../../../utils/audit'
import { batches } from '../../../database/schema'
import { pickBatchFields } from '../../../utils/batch-input'
import { requirePositiveIntParam } from '../../../utils/request'

export default defineAuditedHandler(event => ({ tables: { batches: ['id', requirePositiveIntParam(event, 'id')] } }), async (event) => {
  const id = requirePositiveIntParam(event, 'id')
  const db = getDB(event)
  const existing = await db.select().from(batches).where(eq(batches.id, id)).get()
  if (!existing) throw createError({ statusCode: 404, statusMessage: '找不到這個梯次' })

  // 只更新認得的欄位：原本直接 set(body)，帶 tripId 就能把梯次搬到別的行程
  const updates = pickBatchFields(await readBody(event), existing)
  if (Object.keys(updates).length) await db.update(batches).set(updates).where(eq(batches.id, id)).run()
  return db.select().from(batches).where(eq(batches.id, id)).get()
})
