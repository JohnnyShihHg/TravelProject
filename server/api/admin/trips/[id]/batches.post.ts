import { eq } from 'drizzle-orm'
import { getDB } from '../../../../utils/db'
import { defineAuditedHandler } from '../../../../utils/audit'
import { batches, trips } from '../../../../database/schema'
import { pickBatchFields } from '../../../../utils/batch-input'
import { requirePositiveIntParam } from '../../../../utils/request'

export default defineAuditedHandler(event => ({ tables: { batches: ['tripId', requirePositiveIntParam(event, 'id')] } }), async (event) => {
  const tripId = requirePositiveIntParam(event, 'id')
  const body = pickBatchFields(await readBody(event))
  if (!body.departureDate || !body.returnDate) {
    throw createError({ statusCode: 400, statusMessage: '請填寫出發日期與回程日期' })
  }

  const db = getDB(event)
  if (!await db.select({ id: trips.id }).from(trips).where(eq(trips.id, tripId)).get()) {
    throw createError({ statusCode: 404, statusMessage: '找不到行程' })
  }
  return db.insert(batches).values({
    tripId,
    departureDate: body.departureDate,
    returnDate: body.returnDate,
    flightInfo: body.flightInfo ?? null,
    meetingPoint: body.meetingPoint ?? null,
    priceInfo: body.priceInfo ?? null,
    priceFrom: body.priceFrom ?? null,
    groupSize: body.groupSize ?? null
  }).returning().get()
})
