/** 頁尾「熱門目的地」最多列幾個 */
export const POPULAR_LIMIT = 8

interface Place { id: number, name: string, type: string, parentId: number | null, rank: number }
interface LiveTrip { destinations: { id: number }[], batches: { departureDate: string }[] }

/**
 * 每個地點的行程數與「還沒出發的團數」。國家會連同底下城市一起算，同一個行程只算一次。
 * `trips` 只能傳已上架的行程。
 */
export function withTripCounts<T extends Place>(places: readonly T[], trips: readonly LiveTrip[], today: string) {
  return places.map((place) => {
    const scope = new Set([place.id, ...places.filter(p => p.parentId === place.id).map(p => p.id)])
    const hits = trips.filter(t => t.destinations.some(d => scope.has(d.id)))
    return {
      ...place,
      tripCount: hits.length,
      upcomingCount: hits.reduce((n, t) => n + t.batches.filter(b => b.departureDate >= today).length, 0)
    }
  })
}

/**
 * 熱門目的地：只列有上架行程的地點，排序是 手動置頂 → 還沒出發的團數 → 行程數。
 * 以城市為主；國家只有在底下沒有任何城市可列時才出現（例如行程只掛了國家），
 * 否則「越南」和「峴港」會同時佔掉兩格、點進去又是同一批行程。
 */
export function pickPopular<T extends Place & { tripCount: number, upcomingCount: number }>(
  places: readonly T[],
  limit = POPULAR_LIMIT
): T[] {
  const live = places.filter(p => p.tripCount > 0)
  const parentsOfLiveCities = new Set(live.filter(p => p.type === 'city').map(p => p.parentId))
  // rank 0 是「沒有置頂」，不是第 0 名
  const pinned = (p: T) => p.rank === 0 ? Infinity : p.rank
  return live
    .filter(p => p.type === 'city' || !parentsOfLiveCities.has(p.id))
    .map((place, index) => ({ place, index }))
    .sort((a, b) => {
      const [x, y] = [pinned(a.place), pinned(b.place)]
      if (x !== y) return x - y
      return b.place.upcomingCount - a.place.upcomingCount
        || b.place.tripCount - a.place.tripCount
        || a.index - b.index
    })
    .slice(0, limit)
    .map(({ place }) => place)
}
