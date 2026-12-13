import { eq, inArray, or, and } from 'drizzle-orm'
import type { DB } from './db'
import {
  trips, tripTags, tags, destinations, spots, media, mediaDestinations, mediaSpots,
  tripImages, contentBlocks, batches, tripImports
} from '../database/schema'
import type { DailyItineraryItem, FlightLeg } from './content-blocks'
import { sanitizeBlockData } from './sanitize-html-content'
import { slugify, fallbackSlug, ensureUniqueSlug } from './slug'
import { setTripDestinations, setTripSpots } from './places'

/**
 * 一次建立完整行程的匯入格式（給 AI／MCP 用）。
 *
 * 為什麼不讓 AI 直接打既有的十幾支後台 API：中途任何一步失敗都會留下半成品草稿，
 * 而且每支 API 各自的檢查不一定擋得住 AI 拼錯的資料。這裡先把整包驗證完、
 * 全部通過才寫入；寫入途中失敗就刪掉這次新建的行程、地點、景點。
 *
 * 行程一律是草稿 —— 發布必須由人在後台按。地點與景點則是直接建立
 * （沒有草稿狀態，建立後前台就看得到），內容有誤由人工到後台修正。
 */

/** 既有地點／景點用數字 id；這次要新建的用 newDestinations / newSpots 裡的 ref 字串 */
export type PlaceRef = number | string

export interface NewDestination {
  ref: string
  name: string
  /** 英文網址代稱，例如 vietnam、danang */
  slug: string
  type: 'country' | 'city'
  /** 城市所屬的國家 */
  parent?: PlaceRef
  description?: string
}

export interface NewSpot {
  ref: string
  name: string
  slug: string
  destination?: PlaceRef
  description?: string
  address?: string
  /** 只有 PDF 裡確實有這個景點的照片才填，沒有就留空 */
  coverMediaId?: number
  /** 這個景點的其他照片，會掛到景點相簿，之後其他行程也能重複使用 */
  mediaIds?: number[]
}

export interface TripImportPayload {
  /** 後台「匯入 PDF」或 MCP ingest_pdf 產生的代碼；有給就會記錄關聯並擋重複匯入 */
  importCode?: string
  /** 網站還沒有的地點。同名或同代稱的地點已存在時會直接沿用，不會重複建立 */
  newDestinations?: NewDestination[]
  /** 網站還沒有的景點。已存在時沿用，並補上照片（封面只在原本沒有時才設定） */
  newSpots?: NewSpot[]
  trip: {
    title: string
    summary: string
    days: number
    slug?: string
    seoTitle?: string
    seoDescription?: string
    /** 只會套用已存在的主題標籤，不存在的會列在 warnings */
    tagNames?: string[]
    /** 第一個是主要地點（決定麵包屑） */
    destinationIds?: PlaceRef[]
    spotIds?: PlaceRef[]
  }
  coverMediaId?: number
  /** 行程相簿（不含封面、不含已經插在內文裡的圖） */
  galleryMediaIds?: number[]
  blocks: ImportBlock[]
  batches?: ImportBatch[]
}

export type ImportBlock =
  | { type: 'richtext' | 'highlights', html: string }
  | { type: 'flight', legs: FlightLeg[] }
  | { type: 'daily_itinerary', items: ImportDailyItem[] }

export type ImportDailyItem =
  | { kind: 'day', day: number, title: string, html: string, meals?: Partial<Record<'breakfast' | 'lunch' | 'dinner', string>>, hotel?: string }
  | { kind: 'spotCard', spotId: PlaceRef, caption?: string, imageMediaId?: number }

export interface ImportBatch {
  departureDate: string
  returnDate: string
  flightInfo?: string
  meetingPoint?: string
  priceInfo?: string
  priceFrom?: number
  groupSize?: number
}

export interface ImportIssue {
  path: string
  message: string
}

export interface ValidationResult {
  errors: ImportIssue[]
  warnings: ImportIssue[]
}

const FLIGHT_LEG_FIELDS = ['label', 'date', 'airline', 'fromCode', 'fromName', 'toCode', 'toName', 'departTime', 'arriveTime', 'duration'] as const
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === 'string'
const isNonEmpty = (v: unknown): v is string => isStr(v) && !!v.trim()
const isPosInt = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0
const isPlaceRef = (v: unknown): v is PlaceRef => isPosInt(v) || isNonEmpty(v)

/** 站內圖片網址：把 AI 可能帶上的 http://localhost:3000/media/... 轉回站內相對路徑，換網域才不會壞圖 */
function relativizeMediaUrls(html: string) {
  return html.replace(/(src=["'])https?:\/\/[^/"']+(\/media\/)/g, '$1$2')
}

/** 內文 <img> 用到的站內圖片網址 */
function inlineMediaUrls(html: string) {
  return [...relativizeMediaUrls(html).matchAll(/<img[^>]+src=["'](\/media\/[^"'?#]+)/g)].map(m => m[1]!)
}

function blockHtmls(blocks: unknown[]): string[] {
  const out: string[] = []
  for (const b of blocks) {
    if (!isObj(b)) continue
    if (isStr(b.html)) out.push(b.html)
    if (Array.isArray(b.items)) for (const it of b.items) if (isObj(it) && isStr(it.html)) out.push(it.html)
  }
  return out
}

/**
 * 新地點／景點與網站既有資料的對應：同代稱或同名就視為同一個，沿用既有的 id。
 * 驗證與寫入共用，確保 dryRun 看到的結果與實際寫入一致。
 */
async function planPlaces(db: DB, input: Record<string, unknown>) {
  const newDests = Array.isArray(input.newDestinations) ? input.newDestinations.filter(isObj) : []
  const newSpots = Array.isArray(input.newSpots) ? input.newSpots.filter(isObj) : []

  const existingDest = new Map<string, number>()
  for (const d of newDests) {
    if (!isNonEmpty(d.ref)) continue
    const conds = [
      ...(isNonEmpty(d.slug) ? [eq(destinations.slug, d.slug)] : []),
      ...(isNonEmpty(d.name) ? [eq(destinations.name, d.name.trim())] : [])
    ]
    if (!conds.length) continue
    const hit = await db.select({ id: destinations.id }).from(destinations).where(or(...conds)).get()
    if (hit) existingDest.set(d.ref, hit.id)
  }

  const existingSpot = new Map<string, number>()
  for (const s of newSpots) {
    if (!isNonEmpty(s.ref)) continue
    const conds = [
      ...(isNonEmpty(s.slug) ? [eq(spots.slug, s.slug)] : []),
      ...(isNonEmpty(s.name) ? [eq(spots.name, s.name.trim())] : [])
    ]
    if (!conds.length) continue
    const hit = await db.select({ id: spots.id }).from(spots).where(or(...conds)).get()
    if (hit) existingSpot.set(s.ref, hit.id)
  }

  return {
    newDests: newDests as unknown as NewDestination[],
    newSpots: newSpots as unknown as NewSpot[],
    existingDest,
    existingSpot,
    destRefs: new Set(newDests.map(d => d.ref).filter(isNonEmpty)),
    spotRefs: new Set(newSpots.map(s => s.ref).filter(isNonEmpty))
  }
}

/**
 * 行程同時掛了國家和它底下的城市時擋下來：麵包屑本來就會從城市帶出國家，
 * 國家多掛一次只會讓後台與地點頁重複。
 *
 * 原本只給 warning，但實測 Gemini 會無視 warning 照樣送出，所以改成錯誤。
 */
async function rejectCountryWithItsCity(
  db: DB,
  plan: Awaited<ReturnType<typeof planPlaces>>,
  refs: unknown[],
  err: (path: string, message: string) => void
) {
  // 先把每個參照（數字 id、沿用既有的 ref、新建的 ref）都換成「自己的 key + 上層 key」
  const toId = (v: unknown) => isPosInt(v) ? v : isNonEmpty(v) ? plan.existingDest.get(v) : undefined
  const ids = refs.map(toId).filter((v): v is number => v !== undefined)
  const rows = ids.length
    ? await db.select({ id: destinations.id, name: destinations.name, parentId: destinations.parentId })
        .from(destinations).where(inArray(destinations.id, ids)).all()
    : []
  const byId = new Map(rows.map(r => [r.id, r]))

  const nodes = refs.map((v) => {
    const id = toId(v)
    if (id !== undefined) {
      const row = byId.get(id)
      return row ? { key: `id:${id}`, parent: row.parentId ? `id:${row.parentId}` : null, name: row.name } : null
    }
    const d = isNonEmpty(v) ? plan.newDests.find(x => x.ref === v) : undefined
    if (!d) return null
    const p = d.parent
    const parent = p === undefined ? null : toId(p) !== undefined ? `id:${toId(p)}` : `ref:${p}`
    return { key: `ref:${d.ref}`, parent, name: d.name }
  })

  nodes.forEach((n, i) => {
    if (!n) return
    const city = nodes.find(c => c?.parent === n.key)
    if (city) {
      err(`trip.destinationIds[${i}]`, `已經放了「${city.name}」，不能再放它所屬的「${n.name}」（麵包屑會自動帶出國家），請拿掉「${n.name}」`)
    }
  })
}

/** 台灣的今天（YYYY-MM-DD）。Worker 的時區是 UTC，直接用 toISOString 在早上 8 點前會差一天 */
function todayInTaiwan() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)
}

/**
 * 驗證整包資料。dryRun 與正式寫入共用這一支，AI 可以先 dryRun 看錯誤自己修正再送。
 * 錯誤訊息刻意寫得像給人看的（中文、帶路徑），AI 跟人都看得懂。
 */
export async function validateTripImport(db: DB, input: unknown): Promise<ValidationResult> {
  const errors: ImportIssue[] = []
  const warnings: ImportIssue[] = []
  const err = (path: string, message: string) => errors.push({ path, message })
  const warn = (path: string, message: string) => warnings.push({ path, message })

  if (!isObj(input)) {
    err('', '內容必須是 JSON 物件')
    return { errors, warnings }
  }

  // 收集所有參照到的 id，最後一次查資料庫確認存在
  const mediaRefs: { path: string, id: number }[] = []
  const spotIdRefs: { path: string, id: number }[] = []
  const destIdRefs: { path: string, id: number }[] = []

  const plan = await planPlaces(db, input)

  /** 檢查一個地點參照：數字要存在，字串要對得到 newDestinations 的 ref */
  const checkDestRef = (path: string, v: unknown) => {
    if (isPosInt(v)) destIdRefs.push({ path, id: v })
    else if (isNonEmpty(v)) {
      if (!plan.destRefs.has(v)) err(path, `找不到地點 ref「${v}」，請先在 newDestinations 定義`)
    } else err(path, '必須是既有地點的 id，或 newDestinations 的 ref')
  }
  const checkSpotRef = (path: string, v: unknown) => {
    if (isPosInt(v)) spotIdRefs.push({ path, id: v })
    else if (isNonEmpty(v)) {
      if (!plan.spotRefs.has(v)) err(path, `找不到景點 ref「${v}」，請先在 newSpots 定義`)
    } else err(path, '必須是既有景點的 id，或 newSpots 的 ref')
  }

  if (input.newDestinations !== undefined) {
    if (!Array.isArray(input.newDestinations)) err('newDestinations', '必須是陣列')
    else {
      const seen = new Set<string>()
      const slugs = new Set<string>()
      input.newDestinations.forEach((d, i) => {
        const p = `newDestinations[${i}]`
        if (!isObj(d)) return err(p, '必須是物件')
        if (!isNonEmpty(d.ref)) err(`${p}.ref`, '請給一個 ref（例如 vietnam），用來在其他地方參照')
        else if (seen.has(d.ref)) err(`${p}.ref`, `ref「${d.ref}」重複`)
        else seen.add(d.ref)
        if (!isNonEmpty(d.name)) err(`${p}.name`, '請填寫名稱')
        if (isStr(d.slug) && slugs.has(d.slug)) err(`${p}.slug`, `網址代稱「${d.slug}」重複`)
        if (isStr(d.slug)) slugs.add(d.slug)
        if (!isStr(d.slug) || !SLUG_RE.test(d.slug)) err(`${p}.slug`, '網址代稱只能用小寫英文、數字與連字號（例如 danang）')
        if (d.type !== 'country' && d.type !== 'city') err(`${p}.type`, 'type 必須是 country 或 city')
        if (d.type === 'city') {
          if (d.parent === undefined) warn(`${p}.parent`, '城市沒有指定所屬國家，麵包屑會少一層')
          else checkDestRef(`${p}.parent`, d.parent)
        }
        if (d.description !== undefined && !isStr(d.description)) err(`${p}.description`, '必須是文字')
        if (isNonEmpty(d.ref) && plan.existingDest.has(d.ref)) {
          warn(p, `地點「${String(d.name)}」已存在（#${plan.existingDest.get(d.ref)}），會沿用既有的，不重複建立`)
        }
      })
    }
  }

  if (input.newSpots !== undefined) {
    if (!Array.isArray(input.newSpots)) err('newSpots', '必須是陣列')
    else {
      const seen = new Set<string>()
      const slugs = new Set<string>()
      input.newSpots.forEach((s, i) => {
        const p = `newSpots[${i}]`
        if (!isObj(s)) return err(p, '必須是物件')
        if (!isNonEmpty(s.ref)) err(`${p}.ref`, '請給一個 ref（例如 ba-na-hills），用來在其他地方參照')
        else if (seen.has(s.ref)) err(`${p}.ref`, `ref「${s.ref}」重複`)
        else seen.add(s.ref)
        if (!isNonEmpty(s.name)) err(`${p}.name`, '請填寫名稱')
        if (isStr(s.slug) && slugs.has(s.slug)) err(`${p}.slug`, `網址代稱「${s.slug}」重複`)
        if (isStr(s.slug)) slugs.add(s.slug)
        if (!isStr(s.slug) || !SLUG_RE.test(s.slug)) err(`${p}.slug`, '網址代稱只能用小寫英文、數字與連字號（例如 ba-na-hills）')
        if (s.destination !== undefined) checkDestRef(`${p}.destination`, s.destination)
        else warn(`${p}.destination`, '景點沒有指定所在地點')
        for (const f of ['description', 'address']) {
          if (s[f] !== undefined && !isStr(s[f])) err(`${p}.${f}`, '必須是文字')
        }
        if (!isNonEmpty(s.description)) warn(`${p}.description`, '景點沒有介紹文字，景點頁會很空')
        if (s.coverMediaId !== undefined) {
          if (!isPosInt(s.coverMediaId)) err(`${p}.coverMediaId`, '必須是正整數')
          else mediaRefs.push({ path: `${p}.coverMediaId`, id: s.coverMediaId })
        }
        if (s.mediaIds !== undefined) {
          if (!Array.isArray(s.mediaIds) || !s.mediaIds.every(isPosInt)) err(`${p}.mediaIds`, '必須是正整數陣列')
          else s.mediaIds.forEach((id, j) => mediaRefs.push({ path: `${p}.mediaIds[${j}]`, id }))
        }
        if (isNonEmpty(s.ref) && plan.existingSpot.has(s.ref)) {
          warn(p, `景點「${String(s.name)}」已存在（#${plan.existingSpot.get(s.ref)}），會沿用既有的並補上照片`)
        }
      })
    }
  }

  const trip = input.trip
  if (!isObj(trip)) {
    err('trip', '缺少 trip')
  } else {
    if (!isNonEmpty(trip.title)) err('trip.title', '請填寫行程標題')
    if (!isNonEmpty(trip.summary)) err('trip.summary', '請填寫行程摘要')
    if (!Number.isInteger(trip.days) || (trip.days as number) < 1 || (trip.days as number) > 60) {
      err('trip.days', '天數必須是 1～60 的整數')
    }
    if (trip.slug !== undefined) {
      if (!isStr(trip.slug) || !SLUG_RE.test(trip.slug)) {
        err('trip.slug', '網址代稱只能用小寫英文、數字與連字號')
      } else if (await db.select({ id: trips.id }).from(trips).where(eq(trips.slug, trip.slug)).get()) {
        err('trip.slug', `網址代稱「${trip.slug}」已經被使用`)
      }
    }
    for (const key of ['seoTitle', 'seoDescription'] as const) {
      if (trip[key] !== undefined && !isStr(trip[key])) err(`trip.${key}`, '必須是文字')
    }
    if (trip.tagNames !== undefined) {
      if (!Array.isArray(trip.tagNames) || !trip.tagNames.every(isStr)) {
        err('trip.tagNames', '必須是文字陣列')
      } else if (trip.tagNames.length) {
        const found = await db.select({ name: tags.name }).from(tags).where(inArray(tags.name, trip.tagNames)).all()
        const names = new Set(found.map(t => t.name))
        for (const name of trip.tagNames) {
          if (!names.has(name)) warn('trip.tagNames', `主題標籤「${name}」不存在，會略過（需要的話請到後台新增）`)
        }
      }
    }
    if (trip.destinationIds !== undefined) {
      if (!Array.isArray(trip.destinationIds)) err('trip.destinationIds', '必須是陣列')
      else {
        trip.destinationIds.forEach((v, i) => checkDestRef(`trip.destinationIds[${i}]`, v))
        await rejectCountryWithItsCity(db, plan, trip.destinationIds, err)
      }
    }
    if (!Array.isArray(trip.destinationIds) || trip.destinationIds.length === 0) {
      warn('trip.destinationIds', '沒有指定地點，前台麵包屑與地點頁不會出現這個行程')
    }
    if (trip.spotIds !== undefined) {
      if (!Array.isArray(trip.spotIds)) err('trip.spotIds', '必須是陣列')
      else trip.spotIds.forEach((v, i) => checkSpotRef(`trip.spotIds[${i}]`, v))
    }
  }

  if (input.coverMediaId !== undefined) {
    if (!isPosInt(input.coverMediaId)) err('coverMediaId', '必須是正整數')
    else mediaRefs.push({ path: 'coverMediaId', id: input.coverMediaId })
  } else {
    warn('coverMediaId', '沒有指定封面圖')
  }
  if (input.galleryMediaIds !== undefined) {
    if (!Array.isArray(input.galleryMediaIds) || !input.galleryMediaIds.every(isPosInt)) {
      err('galleryMediaIds', '必須是正整數陣列')
    } else {
      input.galleryMediaIds.forEach((id, i) => mediaRefs.push({ path: `galleryMediaIds[${i}]`, id }))
    }
  }

  if (!Array.isArray(input.blocks) || input.blocks.length === 0) {
    err('blocks', '至少要有一個內容區塊')
  } else {
    input.blocks.forEach((block, bi) => {
      const p = `blocks[${bi}]`
      if (!isObj(block)) return err(p, '必須是物件')
      switch (block.type) {
        case 'richtext':
        case 'highlights':
          if (!isNonEmpty(block.html)) err(`${p}.html`, '請提供 HTML 內容')
          break
        case 'flight':
          if (!Array.isArray(block.legs) || block.legs.length === 0) {
            err(`${p}.legs`, '至少要有一個航段')
            break
          }
          block.legs.forEach((leg, li) => {
            if (!isObj(leg)) return err(`${p}.legs[${li}]`, '必須是物件')
            for (const f of FLIGHT_LEG_FIELDS) {
              if (leg[f] !== undefined && !isStr(leg[f])) err(`${p}.legs[${li}].${f}`, '必須是文字')
            }
            if (!isNonEmpty(leg.airline)) err(`${p}.legs[${li}].airline`, '請填寫航空公司與航班')
          })
          break
        case 'daily_itinerary': {
          if (!Array.isArray(block.items) || block.items.length === 0) {
            err(`${p}.items`, '至少要有一天')
            break
          }
          block.items.forEach((item, ii) => {
            const ip = `${p}.items[${ii}]`
            if (!isObj(item)) return err(ip, '必須是物件')
            if (item.kind === 'day') {
              if (!isPosInt(item.day)) err(`${ip}.day`, '天數必須是正整數')
              if (!isNonEmpty(item.title)) err(`${ip}.title`, '請填寫當天標題')
              if (!isStr(item.html)) err(`${ip}.html`, '請提供當天內文 HTML')
              if (item.meals !== undefined) {
                if (!isObj(item.meals)) err(`${ip}.meals`, '必須是物件')
                else for (const m of ['breakfast', 'lunch', 'dinner']) {
                  if (item.meals[m] !== undefined && !isStr(item.meals[m])) err(`${ip}.meals.${m}`, '必須是文字')
                }
              }
              if (item.hotel !== undefined && !isStr(item.hotel)) err(`${ip}.hotel`, '必須是文字')
            } else if (item.kind === 'spotCard') {
              if (!isPlaceRef(item.spotId)) err(`${ip}.spotId`, '必須是既有景點的 id，或 newSpots 的 ref')
              else checkSpotRef(`${ip}.spotId`, item.spotId)
              if (item.imageMediaId !== undefined) {
                if (!isPosInt(item.imageMediaId)) err(`${ip}.imageMediaId`, '必須是正整數')
                else mediaRefs.push({ path: `${ip}.imageMediaId`, id: item.imageMediaId })
              }
              if (item.caption !== undefined && !isStr(item.caption)) err(`${ip}.caption`, '必須是文字')
            } else {
              err(`${ip}.kind`, 'kind 必須是 day 或 spotCard')
            }
          })
          break
        }
        default:
          err(`${p}.type`, 'type 必須是 richtext、highlights、flight 或 daily_itinerary')
      }
    })

    // 內文插圖：只能用站內圖片庫的圖（外部網址日後可能失效，也不在 R2 裡重複利用）
    const urls = blockHtmls(input.blocks).flatMap(inlineMediaUrls)
    if (urls.length) {
      const found = await db.select({ url: media.url }).from(media).where(inArray(media.url, [...new Set(urls)])).all()
      const ok = new Set(found.map(m => m.url))
      for (const u of urls) if (!ok.has(u)) err('blocks', `內文插圖 ${u} 不在圖片庫裡`)
    }
    for (const html of blockHtmls(input.blocks)) {
      if (/<img[^>]+src=["'](?!\/media\/|https?:\/\/[^/"']+\/media\/)/.test(html)) {
        warn('blocks', '內文有不在圖片庫的外部圖片，日後可能失效')
        break
      }
    }
  }

  if (input.batches !== undefined) {
    if (!Array.isArray(input.batches)) {
      err('batches', '必須是陣列')
    } else {
      input.batches.forEach((b, i) => {
        const p = `batches[${i}]`
        if (!isObj(b)) return err(p, '必須是物件')
        const dep = b.departureDate
        const ret = b.returnDate
        if (!isStr(dep) || !DATE_RE.test(dep)) err(`${p}.departureDate`, '格式必須是 YYYY-MM-DD')
        if (!isStr(ret) || !DATE_RE.test(ret)) err(`${p}.returnDate`, '格式必須是 YYYY-MM-DD')
        if (isStr(dep) && isStr(ret) && DATE_RE.test(dep) && DATE_RE.test(ret) && ret < dep) {
          err(`${p}.returnDate`, '回程日期不能早於出發日期')
        }
        // 已經出發過的梯次沒有意義，通常是 AI 在 PDF 沒寫日期時自己編的（實測 Gemini 會這樣做）
        if (isStr(dep) && DATE_RE.test(dep) && dep < todayInTaiwan()) {
          err(`${p}.departureDate`, `出發日期 ${dep} 已經過了。PDF 沒有寫出發日期的話，不要建立梯次（batches 整個省略），由使用者到後台補上`)
        }
        for (const f of ['flightInfo', 'meetingPoint', 'priceInfo']) {
          if (b[f] !== undefined && !isStr(b[f])) err(`${p}.${f}`, '必須是文字')
        }
        for (const f of ['priceFrom', 'groupSize']) {
          if (b[f] !== undefined && !isPosInt(b[f])) err(`${p}.${f}`, '必須是正整數')
        }
      })
    }
  } else {
    warn('batches', '沒有出團梯次（PDF 沒寫出發日期時這是正確的，不要自己編日期），請提醒使用者到後台補上，否則前台出團日曆不會出現這個行程')
  }

  if (input.importCode !== undefined && !isStr(input.importCode)) err('importCode', '必須是文字')

  // 參照檢查：AI 最常出錯的地方就是編造不存在的 id
  const checkRefs = async (refs: { path: string, id: number }[], table: typeof media | typeof spots | typeof destinations, label: string) => {
    if (!refs.length) return
    const ids = [...new Set(refs.map(r => r.id))]
    const found = await db.select({ id: table.id }).from(table).where(inArray(table.id, ids)).all()
    const ok = new Set(found.map(r => r.id))
    for (const r of refs) if (!ok.has(r.id)) err(r.path, `${label} #${r.id} 不存在`)
  }
  await checkRefs(mediaRefs, media, '圖片')
  await checkRefs(spotIdRefs, spots, '景點')
  await checkRefs(destIdRefs, destinations, '地點')

  return { errors, warnings }
}

/** 呼叫前必須先通過 validateTripImport */
export async function applyTripImport(db: DB, payload: TripImportPayload, importId?: number) {
  const plan = await planPlaces(db, payload as unknown as Record<string, unknown>)
  const createdDestIds: number[] = []
  const createdSpotIds: number[] = []
  const destIdByRef = new Map(plan.existingDest)
  const spotIdByRef = new Map(plan.existingSpot)
  const destId = (v: PlaceRef) => (typeof v === 'number' ? v : destIdByRef.get(v))
  const spotId = (v: PlaceRef) => (typeof v === 'number' ? v : spotIdByRef.get(v))
  let tripId: number | undefined

  try {
    // 地點：國家可能還沒建，城市要等它的 parent 有 id 才能建，所以分輪處理
    let pending = plan.newDests.filter(d => !destIdByRef.has(d.ref))
    while (pending.length) {
      const ready = pending.filter(d => d.parent === undefined || destId(d.parent) !== undefined)
      if (!ready.length) throw new Error('地點的上下層關係有循環，無法建立')
      for (const d of ready) {
        const row = await db.insert(destinations).values({
          slug: d.slug,
          name: d.name.trim(),
          type: d.type,
          parentId: d.parent !== undefined ? destId(d.parent)! : null,
          description: d.description?.trim() || null
        }).returning({ id: destinations.id }).get()
        createdDestIds.push(row.id)
        destIdByRef.set(d.ref, row.id)
      }
      pending = pending.filter(d => !ready.includes(d))
    }

    for (const s of plan.newSpots) {
      const destinationId = s.destination !== undefined ? destId(s.destination) ?? null : null
      let id = spotIdByRef.get(s.ref)
      if (id === undefined) {
        const row = await db.insert(spots).values({
          slug: s.slug,
          name: s.name.trim(),
          destinationId,
          description: s.description?.trim() || null,
          address: s.address?.trim() || null,
          coverMediaId: s.coverMediaId ?? null
        }).returning({ id: spots.id }).get()
        id = row.id
        createdSpotIds.push(id)
        spotIdByRef.set(s.ref, id)
      } else if (s.coverMediaId) {
        // 既有景點：只在原本沒有封面時補上，不覆蓋人工挑過的
        const existing = await db.select({ cover: spots.coverMediaId }).from(spots).where(eq(spots.id, id)).get()
        if (!existing?.cover) await db.update(spots).set({ coverMediaId: s.coverMediaId }).where(eq(spots.id, id)).run()
      }
      // 照片掛到景點與它所在的地點，景點頁、地點頁的相簿就會自動出現，其他行程也能重複使用
      const photos = [...new Set([...(s.coverMediaId ? [s.coverMediaId] : []), ...(s.mediaIds ?? [])])]
      for (const mediaId of photos) {
        await linkMediaToSpot(db, mediaId, id)
        if (destinationId) await linkMediaToDestination(db, mediaId, destinationId)
      }
    }

    const t = payload.trip
    const exists = async (s: string) => !!(await db.select({ id: trips.id }).from(trips).where(eq(trips.slug, s)).get())
    const slug = t.slug ?? await ensureUniqueSlug(slugify(t.title) || fallbackSlug('trip'), exists)

    const trip = await db.insert(trips).values({
      slug,
      title: t.title.trim(),
      summary: t.summary.trim(),
      days: t.days,
      status: 'draft',
      isFeatured: false,
      rank: 0,
      seoTitle: t.seoTitle?.trim() || null,
      seoDescription: t.seoDescription?.trim() || null
    }).returning().get()
    tripId = trip.id

    if (t.tagNames?.length) {
      const found = await db.select({ id: tags.id }).from(tags).where(inArray(tags.name, t.tagNames)).all()
      for (const tag of found) await db.insert(tripTags).values({ tripId: trip.id, tagId: tag.id }).run()
    }
    const tripDestIds = (t.destinationIds ?? []).map(destId).filter((v): v is number => v !== undefined)
    const tripSpotIds = (t.spotIds ?? []).map(spotId).filter((v): v is number => v !== undefined)
    if (tripDestIds.length) await setTripDestinations(db, trip.id, tripDestIds)
    if (tripSpotIds.length) await setTripSpots(db, trip.id, tripSpotIds)

    const imageIds = [
      ...(payload.coverMediaId ? [payload.coverMediaId] : []),
      ...(payload.galleryMediaIds ?? []).filter(id => id !== payload.coverMediaId)
    ]
    for (const [i, mediaId] of [...new Set(imageIds)].entries()) {
      await db.insert(tripImages).values({
        tripId: trip.id, mediaId, isCover: mediaId === payload.coverMediaId, sortOrder: i
      }).run()
    }

    for (const [i, block] of payload.blocks.entries()) {
      await db.insert(contentBlocks).values({
        tripId: trip.id,
        type: block.type,
        sortOrder: i,
        // 富文本會被前台用 v-html 原樣渲染，跟其他寫入路徑一樣一定要先清洗
        data: JSON.stringify(sanitizeBlockData(toBlockData(block, spotId)))
      }).run()
    }

    for (const b of payload.batches ?? []) {
      await db.insert(batches).values({
        tripId: trip.id,
        departureDate: b.departureDate,
        returnDate: b.returnDate,
        flightInfo: b.flightInfo || null,
        meetingPoint: b.meetingPoint || null,
        priceInfo: b.priceInfo || null,
        priceFrom: b.priceFrom ?? null,
        groupSize: b.groupSize ?? null
      }).run()
    }

    // 行程用到的所有照片（封面、相簿、內文插圖、景點小卡）都掛到主要地點，
    // 地點頁相簿會自動出現，之後同地區的行程也找得到這些照片
    if (tripDestIds[0]) {
      const inlineUrls = blockHtmls(payload.blocks).flatMap(inlineMediaUrls)
      const inlineIds = inlineUrls.length
        ? (await db.select({ id: media.id }).from(media).where(inArray(media.url, [...new Set(inlineUrls)])).all()).map(m => m.id)
        : []
      const cardIds = payload.blocks.flatMap(b => b.type === 'daily_itinerary'
        ? b.items.flatMap(it => (it.kind === 'spotCard' && it.imageMediaId ? [it.imageMediaId] : []))
        : [])
      for (const mediaId of new Set([...imageIds, ...inlineIds, ...cardIds])) {
        await linkMediaToDestination(db, mediaId, tripDestIds[0])
      }
    }

    if (importId) {
      await db.update(tripImports).set({ tripId: trip.id }).where(eq(tripImports.id, importId)).run()
    }

    return {
      trip,
      createdDestinations: plan.newDests.filter(d => createdDestIds.includes(destIdByRef.get(d.ref)!)).map(d => ({ id: destIdByRef.get(d.ref)!, name: d.name, slug: d.slug })),
      createdSpots: plan.newSpots.filter(s => createdSpotIds.includes(spotIdByRef.get(s.ref)!)).map(s => ({ id: spotIdByRef.get(s.ref)!, name: s.name, slug: s.slug })),
      reusedDestinations: [...plan.existingDest.values()],
      reusedSpots: [...plan.existingSpot.values()]
    }
  } catch (e) {
    // 不留半成品：行程底下的資料都是 ON DELETE CASCADE；這次新建的景點、地點一併刪掉
    if (tripId) await db.delete(trips).where(eq(trips.id, tripId)).run()
    if (createdSpotIds.length) await db.delete(spots).where(inArray(spots.id, createdSpotIds)).run()
    // 城市先刪、國家後刪（parent_id 是 SET NULL，順序其實不影響正確性，只是比較乾淨）
    for (const id of [...createdDestIds].reverse()) await db.delete(destinations).where(eq(destinations.id, id)).run()
    throw e
  }
}

async function linkMediaToSpot(db: DB, mediaId: number, spotId: number) {
  const hit = await db.select().from(mediaSpots).where(and(eq(mediaSpots.mediaId, mediaId), eq(mediaSpots.spotId, spotId))).get()
  if (!hit) await db.insert(mediaSpots).values({ mediaId, spotId }).run()
}

async function linkMediaToDestination(db: DB, mediaId: number, destinationId: number) {
  const hit = await db.select().from(mediaDestinations)
    .where(and(eq(mediaDestinations.mediaId, mediaId), eq(mediaDestinations.destinationId, destinationId))).get()
  if (!hit) await db.insert(mediaDestinations).values({ mediaId, destinationId }).run()
}

/** 匯入格式比儲存格式寬鬆（餐食、飯店可省略、景點小卡不用自己編 id），在這裡補齊 */
function toBlockData(block: ImportBlock, spotId: (v: PlaceRef) => number | undefined) {
  switch (block.type) {
    case 'richtext':
    case 'highlights':
      return { html: relativizeMediaUrls(block.html) }
    case 'flight':
      return {
        legs: block.legs.map(leg => Object.fromEntries(FLIGHT_LEG_FIELDS.map(f => [f, leg[f] ?? ''])) as unknown as FlightLeg)
      }
    case 'daily_itinerary':
      return {
        items: block.items.map((item, i): DailyItineraryItem => item.kind === 'day'
          ? {
              kind: 'day',
              day: item.day,
              title: item.title,
              html: relativizeMediaUrls(item.html),
              meals: { breakfast: item.meals?.breakfast ?? '', lunch: item.meals?.lunch ?? '', dinner: item.meals?.dinner ?? '' },
              hotel: item.hotel ?? ''
            }
          : {
              kind: 'spotCard',
              id: `import-${Date.now().toString(36)}-${i}`,
              spotId: spotId(item.spotId)!,
              ...(item.caption ? { caption: item.caption } : {}),
              ...(item.imageMediaId ? { imageMediaId: item.imageMediaId } : {})
            })
      }
  }
}

/** Cloudflare Access 補上後，這個標頭會是登入者 email；Service Token 則沒有 email，記 client id */
export function importActor(headers: { get: (k: string) => string | null | undefined }) {
  return headers.get('cf-access-authenticated-user-email')
    || headers.get('cf-access-client-id')
    || 'local'
}
