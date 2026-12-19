import { getDB } from '../../utils/db'
import { listDestinations, listDestinationsWithCounts } from '../../utils/places'
import { pickPopular } from '../../lib/places/popular'

/**
 * ?view=popular 頁尾的熱門目的地（只有有上架行程的，最多 8 個）
 * ?view=all     所有目的地，附上架行程數
 * 都沒給時回傳完整清單，給篩選與後台選單用。
 */
export default defineEventHandler(async (event) => {
  const db = getDB(event)
  const query = getQuery(event)

  if (query.view === 'popular') return pickPopular(await listDestinationsWithCounts(db))
  if (query.view === 'all') return listDestinationsWithCounts(db)

  const type = typeof query.type === 'string' ? query.type : ''
  const items = await listDestinations(db)
  if (type === 'country' || type === 'city') return items.filter(d => d.type === type)
  return items
})
