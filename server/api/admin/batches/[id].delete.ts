import { eq } from 'drizzle-orm'
import { getDB } from '../../../utils/db'
import { defineAuditedHandler } from '../../../utils/audit'
import { batches } from '../../../database/schema'
import { requirePositiveIntParam } from '../../../utils/request'

export default defineAuditedHandler(event => ({ tables: { batches: ['id', requirePositiveIntParam(event, 'id')] } }), async (event) => {
  const id = requirePositiveIntParam(event, 'id')
  const db = getDB(event)
  await db.delete(batches).where(eq(batches.id, id)).run()
  return { ok: true }
})
