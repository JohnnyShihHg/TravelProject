import { eq } from 'drizzle-orm'
import { getDB } from '../../../utils/db'
import { defineAuditedHandler } from '../../../utils/audit'
import { tripImages } from '../../../database/schema'
import { requirePositiveIntParam } from '../../../utils/request'

export default defineAuditedHandler(event => ({ tables: { tripImages: ['id', requirePositiveIntParam(event, 'id')] } }), async (event) => {
  const id = requirePositiveIntParam(event, 'id')
  const db = getDB(event)
  await db.delete(tripImages).where(eq(tripImages.id, id)).run()
  return { ok: true }
})
