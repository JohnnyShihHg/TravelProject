import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { importServerModule } from './helpers/server-loader.mjs'

const { withTripCounts, pickPopular } = await importServerModule('server/lib/places/popular.ts')

const country = (id, name, rank = 0) => ({ id, name, type: 'country', parentId: null, rank })
const city = (id, name, parentId, rank = 0) => ({ id, name, type: 'city', parentId, rank })
const trip = (destIds, dates) => ({ destinations: destIds.map(id => ({ id })), batches: dates.map(departureDate => ({ departureDate })) })
const names = list => list.map(p => p.name)

const TODAY = '2026-12-19'
const PAST = '2026-11-06'
const SOON = '2027-01-31'

describe('熱門目的地', () => {
  it('counts trips and upcoming departures, including cities under a country only once', () => {
    const places = [country(1, '越南'), city(2, '峴港', 1), city(3, '河內', 1)]
    const counted = withTripCounts(places, [trip([1, 2], [PAST, SOON, TODAY]), trip([3], [PAST])], TODAY)
    assert.deepEqual(counted.map(p => [p.name, p.tripCount, p.upcomingCount]), [['越南', 2, 2], ['峴港', 1, 2], ['河內', 1, 0]])
  })

  it('orders by pinned, then upcoming departures, then trips, and hides places without live trips', () => {
    const places = [
      country(1, '越南'), city(2, '峴港', 1), city(3, '河內', 1, 2), city(4, '順化', 1),
      country(5, '日本'), city(6, '沖繩', 5), city(7, '秋田', 5), city(8, '東京', 5, 1)
    ]
    const trips = [trip([2], [PAST]), trip([2], []), trip([3], []), trip([6], [PAST]), trip([7], [SOON]), trip([8], [])]
    assert.deepEqual(names(pickPopular(withTripCounts(places, trips, TODAY))), ['東京', '河內', '秋田', '峴港', '沖繩'])
  })

  it('lists a country only when none of its cities can be listed, and respects the limit', () => {
    const places = [country(1, '韓國'), city(2, '首爾', 1), country(3, '泰國'), city(4, '曼谷', 3)]
    const live = withTripCounts(places, [trip([1], [SOON]), trip([3, 4], [])], TODAY)
    assert.deepEqual(names(pickPopular(live)), ['韓國', '曼谷'])
    assert.deepEqual(names(pickPopular(live, 1)), ['韓國'])
  })
})
