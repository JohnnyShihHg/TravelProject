import { todayInTaiwan } from '../utils/date.js'
import { TRIP_BADGES } from '../utils/trip-badges.js'

/**
 * 既有行程、區塊、梯次、地點與景點的編輯 MCP 工具（純 JS，無外部相依）。
 */

/** 每日行程：get_trip 讀出來會帶 day.spots／spotCard.spot 的展開資料，寫回時拿掉；小卡沒有 id 的補一個 */
function cleanBlockData(type, data) {
  if (type !== 'daily_itinerary' || !Array.isArray(data.items)) return data
  return {
    ...data,
    items: data.items.map((it, i) => {
      if (it.kind === 'day') {
        const rest = { ...it }
        delete rest.spots
        return rest
      }
      if (it.kind !== 'spotCard') return it
      const rest = { ...it }
      delete rest.spot
      delete rest.imageUrl
      return { ...rest, id: rest.id || `mcp-${Date.now().toString(36)}-${i}` }
    })
  }
}

/** 檢查 daily_itinerary 的 day.spotIds 與 spotCard.spotId 是否均為數字 id（防止字串 ref 寫入資料庫） */
function findNonNumericSpotRef(type, data) {
  if (type !== 'daily_itinerary') return undefined
  for (const it of data.items ?? []) {
    if (it.kind === 'spotCard' && typeof it.spotId !== 'number') return it
    if (it.kind === 'day' && Array.isArray(it.spotIds) && it.spotIds.some(id => typeof id !== 'number')) return it
  }
  return undefined
}

export function registerEditTools(server, {
  z,
  schemas,
  api,
  send,
  done,
  pick,
  loadTrip,
  tripLinks,
  json,
  fail
}) {
  const { block, dateStr, batchFields, destFields, spotFields } = schemas

  server.registerTool('list_trips', {
    title: '列出行程',
    description: '列出網站所有行程：id、標題、狀態、卡片標籤、精選、地點，以及每個梯次的日期與價格（departed 代表出發日已過；ended 代表所有梯次都出發了）。用來找到使用者說的是哪一個行程、找出過期的團，或批次調價前算價格。',
    annotations: { readOnlyHint: true },
    inputSchema: {}
  }, async () => {
    const r = await api('/api/admin/trips')
    if (!r.ok) return fail(`讀取失敗（${r.status}）`)
    const today = todayInTaiwan()
    return json(r.body.map(t => ({
      id: t.id,
      title: t.title,
      status: t.status,
      ended: !!t.isEnded,
      badge: t.badge ?? null,
      isFeatured: !!t.isFeatured,
      rank: t.rank,
      days: t.days,
      destinations: (t.destinations ?? []).map(d => d.name),
      batches: (t.batches ?? []).map(b => ({
        batchId: b.id,
        ...pick(b, ['departureDate', 'returnDate', 'priceFrom', 'priceInfo']),
        departed: b.departureDate < today
      })),
      updatedAt: t.updatedAt
    })))
  })

  server.registerTool('get_trip', {
    title: '讀取行程完整內容',
    description: '取得一個行程的所有資料：基本資料、狀態、地點、景點、相簿圖片、內容區塊（含 blockId 與完整 data）、出團梯次（含 batchId）。修改前一定要先讀。',
    annotations: { readOnlyHint: true },
    inputSchema: { tripId: z.number().int().positive() }
  }, async ({ tripId }) => {
    const t = await loadTrip(tripId)
    if (!t) return fail(`找不到行程 #${tripId}`)
    return json({
      id: t.id,
      status: t.status,
      ended: !!t.isEnded,
      title: t.title,
      summary: t.summary,
      days: t.days,
      slug: t.slug,
      badge: t.badge ?? null,
      isFeatured: !!t.isFeatured,
      rank: t.rank,
      seoTitle: t.seoTitle,
      seoDescription: t.seoDescription,
      tagNames: (t.tags ?? []).map(x => x.name),
      destinations: (t.destinations ?? []).map(d => ({ id: d.id, name: d.name, type: d.type, parent: d.parent?.name ?? null, isPrimary: d.isPrimary })),
      spots: (t.spots ?? []).map(x => ({ id: x.id, name: x.name, destinationId: x.destinationId })),
      images: (t.images ?? []).map(i => ({ mediaId: i.mediaId, isCover: i.isCover, src: i.url })),
      blocks: (t.blocks ?? []).map(b => ({ blockId: b.id, type: b.type, ...(b.snippetId ? { snippetId: b.snippetId } : {}), data: b.data })),
      batches: (t.batches ?? []).map(b => ({ batchId: b.id, ...pick(b, ['departureDate', 'returnDate', 'flightInfo', 'meetingPoint', 'priceInfo', 'priceFrom', 'groupSize']) })),
      ...tripLinks(t.id)
    })
  })

  server.registerTool('update_trip', {
    title: '修改行程基本資料',
    description: '修改行程的標題、摘要、天數、網址代稱、SEO、卡片標籤、首頁精選、排序、主題標籤、地點、景點。只帶要改的欄位；destinationIds、spotIds、tagNames 是整組替換（要保留的也要帶上）。上下架用 set_trip_status，價格用 update_batches。',
    inputSchema: {
      tripId: z.number().int().positive(),
      title: z.string().optional(),
      summary: z.string().optional(),
      days: z.number().int().min(1).max(60).optional(),
      slug: z.string().optional().describe('小寫英數與連字號'),
      seoTitle: z.string().optional(),
      seoDescription: z.string().optional(),
      badge: z.enum(TRIP_BADGES).nullable().optional().describe('行程卡與行程頁上的狀態標籤，null 代表不顯示'),
      isFeatured: z.boolean().optional().describe('true 會出現在首頁「當前熱門」'),
      rank: z.number().int().optional().describe('排序，數字越小越前面'),
      tagNames: z.array(z.string()).optional().describe('整組替換；只能用 list_places 的 tagNames'),
      destinationIds: z.array(z.number().int().positive()).optional().describe('整組替換，第一個是主要地點；只放城市，不要同時放城市所屬的國家'),
      spotIds: z.array(z.number().int().positive()).optional().describe('整組替換')
    }
  }, async ({ tripId, ...fields }) => {
    if (fields.destinationIds?.length) {
      const all = await api('/api/admin/destinations')
      if (!all.ok) return fail('讀取地點失敗')
      const byId = new Map(all.body.map(d => [d.id, d]))
      const missing = fields.destinationIds.filter(id => !byId.has(id))
      if (missing.length) return fail(`地點 ${missing.join('、')} 不存在`)
      const dup = fields.destinationIds.find(id => fields.destinationIds.some(c => byId.get(c)?.parentId === id))
      if (dup) return fail(`已經放了「${byId.get(dup).name}」底下的城市，不能再放「${byId.get(dup).name}」，請拿掉`)
    }
    const r = await send('PATCH', `/api/admin/trips/${tripId}`, fields)
    if (!r.ok) return fail(r.body?.statusMessage || `修改失敗（${r.status}）`)
    return json({ ok: true, id: tripId, status: r.body.status, changed: Object.keys(fields), ...tripLinks(tripId) })
  })

  server.registerTool('update_trip_images', {
    title: '調整行程封面與相簿',
    description: '設定行程封面、把圖加進相簿或從相簿移除（用 mediaId）。只是取消關聯，圖片本身留在圖片庫。內文裡的 <img> 要用 update_block 改。',
    inputSchema: {
      tripId: z.number().int().positive(),
      coverMediaId: z.number().int().positive().optional(),
      addMediaIds: z.array(z.number().int().positive()).optional(),
      removeMediaIds: z.array(z.number().int().positive()).optional()
    }
  }, async ({ tripId, coverMediaId, addMediaIds = [], removeMediaIds = [] }) => {
    const t = await loadTrip(tripId)
    if (!t) return fail(`找不到行程 #${tripId}`)
    for (const mediaId of removeMediaIds) {
      const row = (t.images ?? []).find(i => i.mediaId === mediaId)
      if (!row) continue
      const r = await send('DELETE', `/api/admin/trip-images/${row.id}`)
      if (!r.ok) return fail(`移除圖片 ${mediaId} 失敗：${r.body?.statusMessage ?? r.status}`)
    }
    for (const mediaId of addMediaIds) {
      const r = await send('POST', `/api/admin/trips/${tripId}/images`, { mediaId })
      if (!r.ok) return fail(`加入圖片 ${mediaId} 失敗：${r.body?.statusMessage ?? r.status}`)
    }
    if (coverMediaId) {
      const r = await send('POST', `/api/admin/trips/${tripId}/images`, { mediaId: coverMediaId, isCover: true })
      if (!r.ok) return fail(`設定封面失敗：${r.body?.statusMessage ?? r.status}`)
    }
    const after = await loadTrip(tripId)
    return json({ ok: true, images: (after?.images ?? []).map(i => ({ mediaId: i.mediaId, isCover: i.isCover })), ...tripLinks(tripId) })
  })

  server.registerTool('update_block', {
    title: '修改內容區塊',
    description: '整塊替換一個內容區塊（行程總覽、航班、每日行程、說明文字）。先用 get_trip 拿到目前的 data，改好後整塊送回；區塊類型不能變。每日行程的 day.spotIds 與 spotCard.spotId 都要用數字 id。',
    inputSchema: {
      tripId: z.number().int().positive(),
      blockId: z.number().int().positive(),
      block
    }
  }, async ({ tripId, blockId, block: input }) => {
    const t = await loadTrip(tripId)
    const current = t?.blocks?.find(b => b.id === blockId)
    if (!current) return fail(`行程 #${tripId} 沒有區塊 #${blockId}`)
    if (current.snippetId) return fail(`區塊 #${blockId} 連動範本 #${current.snippetId}，要改內容請用 update_snippet（會一起更新所有插入它的行程）`)
    if (current.type !== input.type) return fail(`區塊 #${blockId} 是 ${current.type}，不能改成 ${input.type}`)
    const { type, ...data } = input
    if (findNonNumericSpotRef(type, data)) {
      return fail('每日行程的 day.spotIds 與景點小卡 spotId 都要用數字 id（新景點先用 create_spot 建立）')
    }
    const r = await send('PATCH', `/api/admin/blocks/${blockId}`, { data: cleanBlockData(type, data) })
    return done(r, tripLinks(tripId))
  })

  server.registerTool('add_block', {
    title: '新增內容區塊',
    description: '在行程最後面新增一個內容區塊。每日行程的 day.spotIds 與景點小卡 spotId 都要用數字 id。',
    inputSchema: { tripId: z.number().int().positive(), block }
  }, async ({ tripId, block: input }) => {
    const { type, ...data } = input
    if (findNonNumericSpotRef(type, data)) {
      return fail('每日行程的 day.spotIds 與景點小卡 spotId 都要用數字 id（新景點先用 create_spot 建立）')
    }
    const r = await send('POST', `/api/admin/trips/${tripId}/blocks`, { type, data: cleanBlockData(type, data) })
    return done(r, tripLinks(tripId))
  })

  server.registerTool('delete_block', {
    title: '刪除內容區塊',
    description: '刪除行程的一個內容區塊。刪除前先跟使用者確認。',
    annotations: { destructiveHint: true },
    inputSchema: { tripId: z.number().int().positive(), blockId: z.number().int().positive() }
  }, async ({ tripId, blockId }) => {
    const t = await loadTrip(tripId)
    if (!t?.blocks?.some(b => b.id === blockId)) return fail(`行程 #${tripId} 沒有區塊 #${blockId}`)
    return done(await send('DELETE', `/api/admin/blocks/${blockId}`), tripLinks(tripId))
  })

  server.registerTool('add_batch', {
    title: '新增出團梯次',
    description: '幫行程新增一個出團梯次。日期一定要是使用者或 PDF 給的，不要自己猜。',
    inputSchema: { tripId: z.number().int().positive(), ...batchFields, departureDate: dateStr, returnDate: dateStr }
  }, async ({ tripId, ...fields }) => {
    if (fields.departureDate < todayInTaiwan()) return fail(`出發日期 ${fields.departureDate} 已經過了`)
    return done(await send('POST', `/api/admin/trips/${tripId}/batches`, fields), tripLinks(tripId))
  })

  server.registerTool('update_batch', {
    title: '修改出團梯次',
    description: '修改梯次的日期、價格、集合地點等，只帶要改的欄位。',
    inputSchema: { tripId: z.number().int().positive(), batchId: z.number().int().positive(), ...batchFields }
  }, async ({ tripId, batchId, ...fields }) => {
    const t = await loadTrip(tripId)
    if (!t?.batches?.some(b => b.id === batchId)) return fail(`行程 #${tripId} 沒有梯次 #${batchId}`)
    if (fields.departureDate && fields.departureDate < todayInTaiwan()) return fail(`出發日期 ${fields.departureDate} 已經過了`)
    return done(await send('PATCH', `/api/admin/batches/${batchId}`, fields), tripLinks(tripId))
  })

  server.registerTool('delete_batch', {
    title: '刪除出團梯次',
    description: '刪除行程的一個出團梯次。',
    annotations: { destructiveHint: true },
    inputSchema: { tripId: z.number().int().positive(), batchId: z.number().int().positive() }
  }, async ({ tripId, batchId }) => {
    const t = await loadTrip(tripId)
    if (!t?.batches?.some(b => b.id === batchId)) return fail(`行程 #${tripId} 沒有梯次 #${batchId}`)
    return done(await send('DELETE', `/api/admin/batches/${batchId}`), tripLinks(tripId))
  })

  server.registerTool('create_destination', {
    title: '新增地點',
    description: '新增國家或城市（城市要指定所屬國家 parentId）。新增後會直接公開。',
    inputSchema: {
      name: z.string(),
      type: z.enum(['country', 'city']),
      parentId: z.number().int().positive().optional(),
      slug: z.string().optional(),
      description: z.string().optional(),
      coverMediaId: z.number().int().positive().optional()
    }
  }, async ({ coverMediaId, ...fields }) => {
    const r = await send('POST', '/api/admin/destinations', fields)
    if (!r.ok || !coverMediaId) return done(r)
    return done(await send('PATCH', `/api/admin/destinations/${r.body.id}`, { coverMediaId }))
  })

  server.registerTool('update_destination', {
    title: '修改地點',
    description: '修改國家或城市的名稱、網址代稱、介紹、封面、置頂順序，或城市所屬的國家。只帶要改的欄位。',
    inputSchema: { destinationId: z.number().int().positive(), ...destFields, parentId: z.number().int().positive().optional().describe('城市所屬的國家'), rank: z.number().int().min(0).optional().describe('頁尾熱門目的地的置頂順序：0 不置頂，1 最前') }
  }, async ({ destinationId, ...fields }) => done(await send('PATCH', `/api/admin/destinations/${destinationId}`, fields)))

  server.registerTool('delete_destination', {
    title: '刪除地點',
    description: '刪除沒有任何城市、景點、行程使用的地點（還在使用中會被擋下）。刪除前先跟使用者確認。',
    annotations: { destructiveHint: true },
    inputSchema: { destinationId: z.number().int().positive() }
  }, async ({ destinationId }) => done(await send('DELETE', `/api/admin/destinations/${destinationId}`)))

  server.registerTool('create_spot', {
    title: '新增景點',
    description: '新增景點。新增後會直接公開；要掛到行程請再用 update_trip 的 spotIds。',
    inputSchema: { ...spotFields, name: z.string() }
  }, async ({ coverMediaId, ...fields }) => {
    const r = await send('POST', '/api/admin/spots', fields)
    if (!r.ok || !coverMediaId) return done(r)
    return done(await send('PATCH', `/api/admin/spots/${r.body.id}`, { coverMediaId }))
  })

  server.registerTool('update_spot', {
    title: '修改景點',
    description: '修改景點的名稱、網址代稱、所在地點、介紹、地址、封面。只帶要改的欄位。',
    inputSchema: { spotId: z.number().int().positive(), ...spotFields }
  }, async ({ spotId, ...fields }) => done(await send('PATCH', `/api/admin/spots/${spotId}`, fields)))

  server.registerTool('delete_spot', {
    title: '刪除景點',
    description: '刪除沒有行程使用的景點（還有行程使用會被擋下，要先用 update_trip 從行程移除）。刪除前先跟使用者確認。',
    annotations: { destructiveHint: true },
    inputSchema: { spotId: z.number().int().positive() }
  }, async ({ spotId }) => done(await send('DELETE', `/api/admin/spots/${spotId}`)))
}
