import { eq } from 'drizzle-orm'
import { getDB } from '../../../utils/db'
import { contentBlocks } from '../../../database/schema'
import { requirePositiveIntParam } from '../../../utils/request'

export default defineEventHandler(async (event) => {
  const id = requirePositiveIntParam(event, 'id')
  const db = getDB(event)
  await db.delete(contentBlocks).where(eq(contentBlocks.id, id)).run()
  return { ok: true }
})
