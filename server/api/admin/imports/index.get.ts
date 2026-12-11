import { desc, eq, sql } from 'drizzle-orm'
import { getDB } from '../../../utils/db'
import { tripImports, tripImportMedia, trips } from '../../../database/schema'

export default defineEventHandler(async (event) => {
  const db = getDB(event)
  return db
    .select({
      id: tripImports.id,
      code: tripImports.code,
      sourceName: tripImports.sourceName,
      createdBy: tripImports.createdBy,
      createdAt: tripImports.createdAt,
      tripId: tripImports.tripId,
      tripTitle: trips.title,
      tripStatus: trips.status,
      imageCount: sql<number>`(SELECT COUNT(*) FROM ${tripImportMedia} WHERE ${tripImportMedia.importId} = ${tripImports.id})`
    })
    .from(tripImports)
    .leftJoin(trips, eq(tripImports.tripId, trips.id))
    .orderBy(desc(tripImports.id))
    .limit(50)
    .all()
})
