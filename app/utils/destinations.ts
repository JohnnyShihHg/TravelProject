export interface DestinationHierarchyItem {
  id: number
  slug: string
  name: string
  type: 'country' | 'city'
  parentId: number | null
}

export interface DestinationGroup<T extends DestinationHierarchyItem> {
  country: T
  cities: T[]
}

export interface GroupedDestinations<T extends DestinationHierarchyItem> {
  countries: T[]
  groups: DestinationGroup<T>[]
  orphanCities: T[]
}

/**
 * 將目的地依「國家 → 所屬城市」分組，並另外列出找不到所屬國家的城市（orphanCities）。
 */
export function groupDestinationsByCountry<T extends DestinationHierarchyItem>(
  destinations: readonly T[]
): GroupedDestinations<T> {
  const countries = destinations.filter(d => d.type === 'country')
  const countryIds = new Set(countries.map(c => c.id))
  const citiesByParent = new Map<number, T[]>()
  const orphanCities: T[] = []

  for (const d of destinations) {
    if (d.type !== 'city') continue
    if (d.parentId !== null && countryIds.has(d.parentId)) {
      const list = citiesByParent.get(d.parentId) ?? []
      list.push(d)
      citiesByParent.set(d.parentId, list)
    } else {
      orphanCities.push(d)
    }
  }

  const groups = countries.map(country => ({
    country,
    cities: citiesByParent.get(country.id) ?? []
  }))

  return { countries, groups, orphanCities }
}

/**
 * 攤平成「國家在前、所屬城市緊接在後」的樹狀列表。
 * 預設保留沒有所屬國家的城市在最後，避免資料不完整時在畫面上消失。
 */
export function buildDestinationTree<T extends DestinationHierarchyItem>(
  destinations: readonly T[],
  options: { includeOrphans?: boolean } = {}
): T[] {
  const { includeOrphans = true } = options
  const { groups, orphanCities } = groupDestinationsByCountry(destinations)
  const tree = groups.flatMap(g => [g.country, ...g.cities])
  return includeOrphans ? [...tree, ...orphanCities] : tree
}

/**
 * 格式化目的地選項文字：城市顯示成「國家 › 城市」，避免同名城市分不清屬於哪個國家。
 */
export function formatDestinationLabel<T extends DestinationHierarchyItem>(
  destination: T,
  allDestinations: readonly T[]
): string {
  if (destination.type === 'city' && destination.parentId !== null) {
    const parent = allDestinations.find(p => p.id === destination.parentId)
    if (parent) return `${parent.name} › ${destination.name}`
  }
  return destination.name
}

/**
 * 產生樹狀排序且帶「國家 › 城市」標籤的下拉選項清單。
 */
export function buildDestinationOptions<
  T extends DestinationHierarchyItem,
  V extends string | number = string
>(
  destinations: readonly T[],
  options: {
    includeOrphans?: boolean
    getValue?: (item: T) => V
  } = {}
): { label: string, value: V }[] {
  const { includeOrphans = true, getValue } = options
  const tree = buildDestinationTree(destinations, { includeOrphans })
  return tree.map(d => ({
    label: formatDestinationLabel(d, destinations),
    value: getValue ? getValue(d) : (String(d.id) as V)
  }))
}
