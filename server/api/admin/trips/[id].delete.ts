import { eq } from 'drizzle-orm'
import { getDB } from '../../../utils/db'
import { defineAuditedHandler, tripTables } from '../../../utils/audit'
import { trips } from '../../../database/schema'
import { requirePositiveIntParam } from '../../../utils/request'

export default defineAuditedHandler((event) => {
  const id = requirePositiveIntParam(event, 'id')
  return { tables: { ...tripTables(id), tripImports: ['tripId', id], contactSubmissions: ['interestedTripId', id] } }
}, async (event) => {
  const id = requirePositiveIntParam(event, 'id')
  const db = getDB(event)
  await db.delete(trips).where(eq(trips.id, id)).run()
  return { ok: true }
})
