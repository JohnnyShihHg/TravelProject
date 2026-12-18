import { eq, inArray, or } from 'drizzle-orm'
import { isValidIsoDate, todayInTaiwan } from '#shared/utils/date.js'
import type { DB } from '../../utils/db'
import { trips, tags, destinations, spots, media } from '../../database/schema'
import { SLUG_RE } from '../../utils/request'
import {
  FLIGHT_LEG_FIELDS,
  isObj, isStr, isNonEmpty, isPosInt, isPlaceRef,
  inlineMediaUrls, blockHtmls,
  type ImportIssue, type NewDestination, type NewSpot, type ValidationResult
} from './types'

/**
 * 新地點／景點與網站既有資料的對應：同代稱或同名就視為同一個，沿用既有的 id。
 * 驗證與寫入共用，確保 dryRun 看到的結果與實際寫入一致。
 */
export async function planPlaces(db: DB, input: Record<string, unknown>) {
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
 */
export async function rejectCountryWithItsCity(
  db: DB,
  plan: Awaited<ReturnType<typeof planPlaces>>,
  refs: unknown[],
  err: (path: string, message: string) => void
) {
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
      const newDestByRef = new Map<string, Record<string, unknown>>()
      const cityParentEntries: { path: string, ref: unknown, parent: unknown }[] = []

      input.newDestinations.forEach((d, i) => {
        const p = `newDestinations[${i}]`
        if (!isObj(d)) return err(p, '必須是物件')
        if (!isNonEmpty(d.ref)) err(`${p}.ref`, '請給一個 ref（例如 vietnam），用來在其他地方參照')
        else if (seen.has(d.ref)) err(`${p}.ref`, `ref「${d.ref}」重複`)
        else {
          seen.add(d.ref)
          newDestByRef.set(d.ref, d)
        }
        if (!isNonEmpty(d.name)) err(`${p}.name`, '請填寫名稱')
        if (isStr(d.slug) && slugs.has(d.slug)) err(`${p}.slug`, `網址代稱「${d.slug}」重複`)
        if (isStr(d.slug)) slugs.add(d.slug)
        if (!isStr(d.slug) || !SLUG_RE.test(d.slug)) err(`${p}.slug`, '網址代稱只能用小寫英文、數字與連字號（例如 danang）')
        if (d.type !== 'country' && d.type !== 'city') err(`${p}.type`, 'type 必須是 country 或 city')
        if (d.type === 'country' && d.parent !== undefined) {
          err(`${p}.parent`, '國家不能指定上層地點')
        }
        if (d.type === 'city') {
          if (d.parent === undefined) warn(`${p}.parent`, '城市沒有指定所屬國家，麵包屑會少一層')
          else {
            checkDestRef(`${p}.parent`, d.parent)
            cityParentEntries.push({ path: `${p}.parent`, ref: d.ref, parent: d.parent })
          }
        }
        if (d.description !== undefined && !isStr(d.description)) err(`${p}.description`, '必須是文字')
        if (isNonEmpty(d.ref) && plan.existingDest.has(d.ref)) {
          warn(p, `地點「${String(d.name)}」已存在（#${plan.existingDest.get(d.ref)}），會沿用既有的，不重複建立`)
        }
      })

      // 檢查 city 的 parent 鏈是否無循環且上層必須是 country
      const dbParentIds = [...new Set(
        cityParentEntries
          .map(e => isPosInt(e.parent)
            ? e.parent
            : isNonEmpty(e.parent)
              ? plan.existingDest.get(e.parent)
              : undefined)
          .filter((id): id is number => id !== undefined)
      )]
      const dbParentRows = dbParentIds.length
        ? await db.select({ id: destinations.id, type: destinations.type })
            .from(destinations).where(inArray(destinations.id, dbParentIds)).all()
        : []
      const dbParentTypeById = new Map(dbParentRows.map(r => [r.id, r.type]))

      for (const entry of cityParentEntries) {
        if (isPosInt(entry.parent)) {
          const parentType = dbParentTypeById.get(entry.parent)
          if (parentType && parentType !== 'country') {
            err(entry.path, '城市的上層地點必須是國家（country）')
          }
          continue
        }
        if (!isNonEmpty(entry.parent)) continue

        const existingParentId = plan.existingDest.get(entry.parent)
        if (existingParentId !== undefined) {
          const parentType = dbParentTypeById.get(existingParentId)
          if (parentType && parentType !== 'country') {
            err(entry.path, '城市的上層地點必須是國家（country）')
          }
          continue
        }

        const directParent = newDestByRef.get(entry.parent)
        if (!directParent) continue

        // 沿著 newDestinations parent 鏈檢查是否形成循環
        const visited = new Set<string>(isNonEmpty(entry.ref) ? [entry.ref] : [])
        let cur: unknown = entry.parent
        let hasCycle = false
        while (isNonEmpty(cur) && !plan.existingDest.has(cur)) {
          if (visited.has(cur)) {
            hasCycle = true
            break
          }
          visited.add(cur)
          cur = newDestByRef.get(cur)?.parent
        }
        if (hasCycle) {
          err(entry.path, '地點的上層參照不能形成循環')
        } else if (directParent.type !== 'country') {
          err(entry.path, '城市的上層地點必須是國家（country）')
        }
      }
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
      const today = todayInTaiwan()
      input.batches.forEach((b, i) => {
        const p = `batches[${i}]`
        if (!isObj(b)) return err(p, '必須是物件')
        const dep = b.departureDate
        const ret = b.returnDate
        if (!isValidIsoDate(dep)) err(`${p}.departureDate`, '格式必須是有效的 YYYY-MM-DD 日期')
        if (!isValidIsoDate(ret)) err(`${p}.returnDate`, '格式必須是有效的 YYYY-MM-DD 日期')
        if (isValidIsoDate(dep) && isValidIsoDate(ret) && ret < dep) {
          err(`${p}.returnDate`, '回程日期不能早於出發日期')
        }
        // 已經出發過的梯次沒有意義，通常是 AI 在 PDF 沒寫日期時自己編的
        if (isValidIsoDate(dep) && dep < today) {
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
