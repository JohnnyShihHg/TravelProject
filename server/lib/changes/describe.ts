import { inArray } from 'drizzle-orm'
import type { DB } from '../../utils/db'
import { destinations, spots, tags, trips } from '../../database/schema'
import type { ContentBlockType } from '#shared/types/trip'
import { HERO_PAGE_LABELS, isHeroPage } from '#shared/utils/hero-pages'
import type { Change } from './diff'
import type { Row, Snapshot, TableName } from './tables'

const FIELD_LABELS: Record<string, string> = {
  title: '標題', name: '名稱', slug: '網址代稱', summary: '摘要', days: '天數', status: '狀態', isFeatured: '首頁精選',
  badge: '狀態標籤', rank: '排序', seoTitle: 'SEO 標題', seoDescription: 'SEO 說明', description: '介紹', address: '地址',
  parentId: '所屬國家', isDomestic: '國內', coverMediaId: '封面圖', destinationId: '所在地點', lat: '緯度', lng: '經度',
  departureDate: '出發日期', returnDate: '回程日期', flightInfo: '班機', meetingPoint: '集合地點', priceInfo: '價格說明',
  priceFrom: '價格', groupSize: '成團人數', mode: '模式', data: '內容', ogMediaId: '分享圖'
}
const BLOCK_LABELS: Record<ContentBlockType, string> = {
  richtext: '說明文字', highlights: '行程亮點', flight: '參考航班', daily_itinerary: '每日行程'
}
/** 太長或只是編號的欄位，只說「有修改」不列內容 */
const OPAQUE = new Set(['data', 'coverMediaId', 'ogMediaId', 'parentId', 'destinationId', 'lat', 'lng'])

function show(field: string, value: unknown) {
  if (value === null || value === undefined || value === '') return '（空白）'
  if (field === 'status') return value === 'published' ? '上架' : '草稿'
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (field === 'priceFrom' && typeof value === 'number') return value.toLocaleString('en-US')
  const text = String(value).replace(/\s+/g, ' ')
  return text.length > 40 ? `${text.slice(0, 40)}…` : text
}

function fieldChanges(c: Change) {
  return Object.keys(c.after ?? {}).map((k) => {
    const label = FIELD_LABELS[k] ?? k
    return OPAQUE.has(k) ? `修改${label}` : `${label} ${show(k, c.before?.[k])} → ${show(k, c.after?.[k])}`
  }).join('；')
}

/** 把差異寫成人看得懂的幾行字。寫入當下就產生並存起來，之後資料被刪掉也看得懂當時改了什麼 */
export async function describeChanges(db: DB, changes: Change[], before: Snapshot, after: Snapshot): Promise<string[]> {
  const full = (c: Change): Row => ({ ...before.get(c.table)?.get(c.key), ...after.get(c.table)?.get(c.key), ...(c.after ?? c.before) })

  const idsOf = (tables: TableName[], col: string) =>
    [...new Set(changes.filter(c => tables.includes(c.table)).map(c => full(c)[col]).filter((v): v is number => typeof v === 'number'))]
  const names = { trips: new Map<unknown, string>(), destinations: new Map<unknown, string>(), spots: new Map<unknown, string>(), tags: new Map<unknown, string>() }
  // 已經被刪掉的查不到，名稱從刪除前的快照補
  for (const snap of [before, after]) {
    for (const t of ['trips', 'destinations', 'spots', 'tags'] as const) {
      for (const row of snap.get(t)?.values() ?? []) names[t].set(row.id, String(row.title ?? row.name))
    }
  }
  const tripIds = idsOf(['tripDestinations', 'tripSpots', 'tripTags', 'tripImages', 'batches', 'contentBlocks'], 'tripId').filter(id => !names.trips.has(id))
  const [tripRows, destRows, spotRows, tagRows] = await Promise.all([
    tripIds.length ? db.select({ id: trips.id, name: trips.title }).from(trips).where(inArray(trips.id, tripIds.slice(0, 90))).all() : [],
    changes.some(c => c.table === 'tripDestinations') ? db.select({ id: destinations.id, name: destinations.name }).from(destinations).all() : [],
    changes.some(c => c.table === 'tripSpots') ? db.select({ id: spots.id, name: spots.name }).from(spots).all() : [],
    changes.some(c => c.table === 'tripTags') ? db.select({ id: tags.id, name: tags.name }).from(tags).all() : []
  ])
  for (const r of tripRows) names.trips.set(r.id, r.name)
  for (const r of destRows) names.destinations.set(r.id, r.name)
  for (const r of spotRows) names.spots.set(r.id, r.name)
  for (const r of tagRows) names.tags.set(r.id, r.name)

  const tripName = (id: unknown) => `「${names.trips.get(id) ?? `行程 #${id}`}」`
  // 整個行程新增或刪除時，底下的梯次、區塊不用再一一列出
  const wholeTrips = new Set(changes.filter(c => c.table === 'trips' && (!c.before || !c.after)).map(c => full(c).id))
  const verb = (c: Change) => (!c.before ? '新增' : !c.after ? '刪除' : '修改')

  const lines = new Set<string>()
  const links = new Map<string, { added: string[], removed: string[], moved: boolean }>()
  let deletedMedia = 0

  for (const c of changes) {
    const row = full(c)
    if (row.tripId !== undefined && c.table !== 'tripImports' && wholeTrips.has(row.tripId)) continue
    switch (c.table) {
      case 'trips':
      case 'destinations':
      case 'spots':
      case 'tags':
      case 'contentSnippets': {
        const kind = { trips: '行程', destinations: '目的地', spots: '景點', tags: '主題標籤', contentSnippets: '內容範本' }[c.table]
        const name = `${kind}「${show('name', c.before?.title ?? c.before?.name ?? row.title ?? row.name)}」`
        lines.add(c.before && c.after ? `${name}：${fieldChanges(c)}` : `${verb(c)}${name}`)
        break
      }
      case 'batches':
        lines.add(c.before && c.after
          ? `${tripName(row.tripId)}${c.before.departureDate ?? row.departureDate} 梯次：${fieldChanges(c)}`
          : `${tripName(row.tripId)}${verb(c)}梯次 ${row.departureDate}`)
        break
      case 'contentBlocks': {
        const onlyOrder = c.before && c.after && Object.keys(c.after).every(k => k === 'sortOrder')
        lines.add(`${tripName(row.tripId)}${onlyOrder ? '調整內容區塊順序' : `${verb(c)}${BLOCK_LABELS[row.type as ContentBlockType] ?? '內容區塊'}`}`)
        break
      }
      case 'tripDestinations':
      case 'tripSpots':
      case 'tripTags': {
        const [label, list, col] = ({
          tripDestinations: ['地點', names.destinations, 'destinationId'],
          tripSpots: ['景點', names.spots, 'spotId'],
          tripTags: ['主題標籤', names.tags, 'tagId']
        } as const)[c.table]
        const id = `${tripName(row.tripId)}${label}`
        const group = links.get(id) ?? { added: [], removed: [], moved: false }
        links.set(id, group)
        const name = list.get(row[col]) ?? `#${row[col]}`
        if (!c.before) group.added.push(name)
        else if (!c.after) group.removed.push(name)
        else group.moved = true
        break
      }
      case 'tripImages':
        lines.add(`${tripName(row.tripId)}調整封面或相簿`)
        break
      case 'heroContent':
        lines.add(`首頁最上方：${fieldChanges(c)}`)
        break
      case 'heroImages':
        lines.add(`調整${isHeroPage(String(row.page)) ? HERO_PAGE_LABELS[String(row.page) as keyof typeof HERO_PAGE_LABELS] : row.page}的大圖`)
        break
      case 'mediaDestinations':
      case 'mediaSpots':
        lines.add('調整圖片所屬的地點或景點')
        break
      case 'media':
        if (!c.after) deletedMedia++
        break
    }
  }
  for (const [id, { added, removed, moved }] of links) {
    const parts = [
      ...(added.length ? [`加入 ${added.join('、')}`] : []),
      ...(removed.length ? [`移除 ${removed.join('、')}`] : []),
      ...(moved && !added.length && !removed.length ? ['調整主要地點'] : [])
    ]
    lines.add(`${id}：${parts.join('，')}`)
  }
  if (deletedMedia) lines.add(`刪除 ${deletedMedia} 張圖片`)

  const all = [...lines]
  return all.length > 20 ? [...all.slice(0, 20), `……還有 ${all.length - 20} 項`] : all
}
