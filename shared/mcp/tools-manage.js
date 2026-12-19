import { todayInTaiwan } from '../utils/date.js'

/**
 * 上下架、批次調價、標籤、首頁大圖、內容範本與圖片庫的 MCP 工具（純 JS，無外部相依）。
 *
 * 影響大或不能復原的動作（上下架、刪除行程、批次調價、刪圖）一律先回傳預覽，
 * 使用者同意後再帶 confirmed: true 呼叫一次才會真的執行。
 */

const formatPrice = n => (n === null || n === undefined ? '未填' : `NT$ ${n.toLocaleString('en-US')}`)

/** 內文裡還寫著舊價格的區塊（39900 與 39,900 兩種寫法都找） */
function blocksMentioning(blocks, price) {
  if (!price) return []
  const pattern = new RegExp(`(?<![\\d,])(?:${price}|${price.toLocaleString('en-US')})(?![\\d,])`)
  return (blocks ?? []).filter(b => pattern.test(JSON.stringify(b.data))).map(b => b.id)
}

export function registerManageTools(server, {
  z,
  schemas,
  api,
  send,
  done,
  loadTrip,
  tripLinks,
  imageContent,
  json,
  fail
}) {
  const { block, batchFields } = schemas
  const id = z.number().int().positive()
  const confirmed = z.boolean().optional().describe('先不要帶，會回傳預覽；把預覽給使用者看過、同意後，再帶 true 執行')
  const needConfirm = preview => json({ executed: false, ...preview, next: '尚未執行。請把以上內容告訴使用者，同意後再用同樣的參數加上 confirmed: true 呼叫一次' })
  const failed = (r, what) => fail(r.body?.statusMessage || `${what}失敗（${r.status}）`)

  server.registerTool('set_trip_status', {
    title: '上架或下架行程',
    description: '上架（published，前台立刻看得到）或下架（draft，前台立刻消失）一個行程。第一次呼叫只回傳預覽與上架前檢查，使用者同意後再帶 confirmed: true。',
    inputSchema: { tripId: id, status: z.enum(['published', 'draft']).describe('published 上架；draft 下架'), confirmed }
  }, async ({ tripId, status, confirmed: ok }) => {
    const t = await loadTrip(tripId)
    if (!t) return fail(`找不到行程 #${tripId}`)
    if (t.status === status) return fail(`「${t.title}」本來就是${status === 'published' ? '上架' : '下架（草稿）'}狀態`)

    if (!ok) {
      const today = todayInTaiwan()
      const upcoming = (t.batches ?? []).filter(b => b.departureDate >= today)
      const days = (t.blocks ?? []).filter(b => b.type === 'daily_itinerary').flatMap(b => b.data?.items ?? []).filter(i => i.kind === 'day')
      const checks = status === 'draft'
        ? []
        : [
            ...(t.coverImageUrl ? [] : ['沒有封面圖']),
            ...(t.batches?.length ? (upcoming.length ? [] : ['所有出團日期都已經過了，前台會顯示成「已結束，歡迎詢問下次出團」']) : ['沒有出團日期']),
            ...(upcoming.some(b => !b.priceFrom) ? ['有還沒出發的梯次沒填價格'] : []),
            ...(days.length ? (days.some(d => d.spotIds?.length) ? [] : ['每日行程沒有綁定景點，不會出現景點卡片']) : ['沒有每日行程']),
            ...(t.destinations?.length ? [] : ['沒有設定地點'])
          ]
      return needConfirm({ trip: { id: t.id, title: t.title }, from: t.status, to: status, upcomingBatches: upcoming.length, checks, ...tripLinks(tripId) })
    }
    const r = await send('PATCH', `/api/admin/trips/${tripId}`, { status })
    if (!r.ok) return failed(r, '修改狀態')
    return json({ executed: true, id: tripId, title: r.body.title, status: r.body.status, ...tripLinks(tripId) })
  })

  server.registerTool('delete_trip', {
    title: '刪除行程',
    description: '永久刪除一個行程（連同梯次與內容區塊，不能復原）。只能刪草稿，已上架的要先下架。多半時候下架就夠了，先問使用者是不是要下架。景點、地點與圖片會保留。',
    annotations: { destructiveHint: true },
    inputSchema: { tripId: id, confirmed }
  }, async ({ tripId, confirmed: ok }) => {
    const t = await loadTrip(tripId)
    if (!t) return fail(`找不到行程 #${tripId}`)
    if (t.status === 'published') return fail(`「${t.title}」還在上架中，要先用 set_trip_status 下架才能刪除`)
    const summary = { trip: { id: t.id, title: t.title }, batches: t.batches?.length ?? 0, blocks: t.blocks?.length ?? 0 }
    if (!ok) return needConfirm({ ...summary, warning: '刪除後不能復原' })
    const r = await send('DELETE', `/api/admin/trips/${tripId}`)
    return r.ok ? json({ executed: true, deleted: summary }) : failed(r, '刪除')
  })

  server.registerTool('update_batches', {
    title: '一次修改多個梯次',
    description: '一次調整多個出團梯次的價格、日期等，可以跨行程（例如「越南團全部降 1,000」）。先用 list_trips 找出 batchId 並算好每一個的新數值。第一次呼叫只回傳修改前後對照，以及內文裡還寫著舊價格的區塊；使用者同意後再帶 confirmed: true。',
    inputSchema: {
      changes: z.array(z.object({ batchId: id, ...batchFields })).min(1).max(100).describe('每個梯次只帶要改的欄位'),
      confirmed
    }
  }, async ({ changes, confirmed: ok }) => {
    const ids = changes.map(c => c.batchId)
    const repeated = ids.find((v, i) => ids.indexOf(v) !== i)
    if (repeated) return fail(`梯次 #${repeated} 重複了，同一個梯次的修改請合併成一筆`)

    const list = await api('/api/admin/trips')
    if (!list.ok) return failed(list, '讀取行程')
    const byBatch = new Map(list.body.flatMap(t => (t.batches ?? []).map(b => [b.id, { trip: t, batch: b }])))
    const missing = ids.filter(v => !byBatch.has(v))
    if (missing.length) return fail(`找不到梯次 ${missing.map(v => `#${v}`).join('、')}`)

    const today = todayInTaiwan()
    const rows = changes.map(({ batchId, ...fields }) => {
      const { trip, batch } = byBatch.get(batchId)
      return { batchId, fields, trip, batch }
    })
    const problems = rows.flatMap(({ batchId, fields, batch }) => {
      const dep = fields.departureDate ?? batch.departureDate
      const ret = fields.returnDate ?? batch.returnDate
      return [
        ...(Object.keys(fields).length ? [] : [`梯次 #${batchId} 沒有要修改的欄位`]),
        ...(fields.departureDate && fields.departureDate < today ? [`梯次 #${batchId} 的出發日期 ${fields.departureDate} 已經過了`] : []),
        ...(ret < dep ? [`梯次 #${batchId} 的回程日期早於出發日期`] : [])
      ]
    })
    if (problems.length) return fail(problems.join('\n'))

    if (!ok) {
      const repriced = rows.filter(r => r.fields.priceFrom !== undefined && r.fields.priceFrom !== r.batch.priceFrom)
      const details = new Map(await Promise.all([...new Set(repriced.map(r => r.trip.id))].map(async v => [v, await loadTrip(v)])))
      return needConfirm({
        changes: rows.map(({ batchId, fields, trip, batch }) => ({
          batchId,
          trip: trip.title,
          status: trip.status,
          departureDate: batch.departureDate,
          ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, k === 'priceFrom'
            ? `${formatPrice(batch[k])} → ${formatPrice(v)}`
            : `${batch[k] ?? '未填'} → ${v}`])),
          ...(repriced.some(r => r.batchId === batchId) && batch.priceInfo && fields.priceInfo === undefined
            ? { reminder: `價格說明沒有一起改，目前寫著「${batch.priceInfo}」` }
            : {})
        })),
        textWithOldPrice: repriced.flatMap(({ trip, batch }) => {
          const blockIds = blocksMentioning(details.get(trip.id)?.blocks, batch.priceFrom)
          return blockIds.length ? [{ tripId: trip.id, trip: trip.title, oldPrice: formatPrice(batch.priceFrom), blockIds, note: '這些區塊的內文還寫著舊價格，要用 update_block 一起改' }] : []
        })
      })
    }

    const updated = []
    for (const { batchId, fields, trip } of rows) {
      const r = await send('PATCH', `/api/admin/batches/${batchId}`, fields)
      // 不能整批復原，所以停在出錯的地方並說清楚哪些已經改了
      if (!r.ok) return fail(`梯次 #${batchId}（${trip.title}）修改失敗：${r.body?.statusMessage ?? r.status}。已經改好的：${updated.map(u => `#${u.batchId}`).join('、') || '無'}，其餘都還沒改`)
      updated.push({ batchId, trip: trip.title, ...fields })
    }
    return json({ executed: true, updated })
  })

  server.registerTool('reorder_blocks', {
    title: '調整內容區塊順序',
    description: '調整行程內容區塊的先後順序。blockIds 要包含這個行程的所有區塊。',
    inputSchema: { tripId: id, blockIds: z.array(id).min(1) }
  }, async ({ tripId, blockIds }) => {
    const t = await loadTrip(tripId)
    if (!t) return fail(`找不到行程 #${tripId}`)
    const current = (t.blocks ?? []).map(b => b.id)
    if (new Set(blockIds).size !== current.length || blockIds.length !== current.length || !blockIds.every(v => current.includes(v))) {
      return fail(`blockIds 必須剛好是這個行程的所有區塊：${current.join('、')}`)
    }
    return done(await send('POST', `/api/admin/trips/${tripId}/blocks/reorder`, { blockIds }), { blockIds, ...tripLinks(tripId) })
  })

  // ── 主題標籤 ──

  server.registerTool('list_tags', {
    title: '列出主題標籤',
    description: '列出主題標籤（親子、蜜月…）的 id、名稱、網址代稱與使用中的行程數。行程卡上的「熱銷中」「最後席次」是另一種，用 update_trip 的 badge 改。',
    annotations: { readOnlyHint: true },
    inputSchema: {}
  }, async () => {
    const r = await api('/api/admin/tags')
    return r.ok ? json(r.body) : failed(r, '讀取標籤')
  })

  server.registerTool('create_tag', {
    title: '新增主題標籤',
    description: '新增主題標籤。新增後用 update_trip 的 tagNames 掛到行程。',
    inputSchema: { name: z.string().min(1), slug: z.string().optional().describe('英文網址代稱，例如 family') }
  }, async fields => done(await send('POST', '/api/admin/tags', fields)))

  server.registerTool('update_tag', {
    title: '修改主題標籤',
    description: '修改主題標籤的名稱或網址代稱，所有使用它的行程會一起更新。',
    inputSchema: { tagId: id, name: z.string().min(1).optional(), slug: z.string().optional() }
  }, async ({ tagId, ...fields }) => done(await send('PATCH', `/api/admin/tags/${tagId}`, fields)))

  server.registerTool('delete_tag', {
    title: '刪除主題標籤',
    description: '刪除沒有行程使用的主題標籤（還在使用會被擋下）。刪除前先跟使用者確認。',
    annotations: { destructiveHint: true },
    inputSchema: { tagId: id }
  }, async ({ tagId }) => done(await send('DELETE', `/api/admin/tags/${tagId}`)))

  // ── 頁面最上方的大圖 ──

  const heroPage = z.enum(['home', 'trips', 'about', 'contact']).describe('home 首頁、trips 行程列表、about 關於我們、contact 聯絡我們')

  server.registerTool('get_hero', {
    title: '讀取頁面大圖與首頁標題',
    description: '讀取某一頁最上方的輪播大圖；首頁另外有標題與社群分享圖。',
    annotations: { readOnlyHint: true },
    inputSchema: { page: heroPage }
  }, async ({ page }) => {
    const r = await api(`/api/hero?page=${page}`)
    if (!r.ok) return failed(r, '讀取')
    return json({
      page,
      ...(page === 'home' ? { title: r.body.title, ogMediaId: r.body.ogMediaId } : {}),
      images: (r.body.images ?? []).map(i => ({ mediaId: i.id, src: i.url }))
    })
  })

  server.registerTool('update_hero', {
    title: '修改頁面大圖與首頁標題',
    description: '修改某一頁最上方的輪播大圖，首頁還可以改標題與社群分享圖。會立刻出現在前台，先跟使用者確認。只帶要改的欄位；mediaIds 是整組替換（最多 8 張，依顯示順序）。',
    inputSchema: {
      page: heroPage,
      title: z.string().min(1).max(200).optional().describe('只有首頁有'),
      mediaIds: z.array(id).max(8).optional().describe('整組替換，依顯示順序'),
      ogMediaId: id.nullable().optional().describe('只有首頁有；null 代表改回自動用第一張大圖')
    }
  }, async ({ page, title, mediaIds, ogMediaId }) => {
    if (page !== 'home' && (title !== undefined || ogMediaId !== undefined)) return fail('標題與分享圖只有首頁（home）可以改')
    if (title === undefined && mediaIds === undefined && ogMediaId === undefined) return fail('沒有要修改的欄位')
    // API 是整頁覆寫，沒帶到的欄位會被清掉，所以先讀目前的值補齊
    const current = await api(`/api/hero?page=${page}`)
    if (!current.ok) return failed(current, '讀取')
    const r = await send('PUT', '/api/admin/hero', {
      page,
      mediaIds: mediaIds ?? (current.body.images ?? []).map(i => i.id),
      ...(page === 'home'
        ? { title: title ?? current.body.title ?? '', ogMediaId: ogMediaId === undefined ? current.body.ogMediaId : ogMediaId }
        : {})
    })
    return done(r, { page })
  })

  // ── 內容範本 ──

  const mode = z.enum(['copy', 'reference']).describe('copy：插入時複製一份，之後各改各的；reference：連動，改範本會一起更新所有插入它的行程')

  server.registerTool('list_snippets', {
    title: '列出內容範本',
    description: '列出可重複使用的內容範本（例如固定的費用說明、注意事項）。',
    annotations: { readOnlyHint: true },
    inputSchema: {}
  }, async () => {
    const r = await api('/api/admin/snippets')
    return r.ok ? json(r.body.map(s => ({ snippetId: s.id, name: s.name, type: s.type, mode: s.mode, data: s.data }))) : failed(r, '讀取範本')
  })

  /** 連動這個範本的行程 */
  async function tripsUsingSnippet(snippetId) {
    const list = await api('/api/admin/trips')
    if (!list.ok) throw new Error(`讀取行程失敗（${list.status}）`)
    const trips = await Promise.all(list.body.map(t => loadTrip(t.id)))
    return trips.filter(t => t?.blocks?.some(b => b.snippetId === snippetId)).map(t => ({ id: t.id, title: t.title, status: t.status }))
  }

  server.registerTool('create_snippet', {
    title: '新增內容範本',
    description: '把一段內容存成範本，之後用 add_block_from_snippet 插入行程。',
    inputSchema: { name: z.string().min(1), mode: mode.optional(), block }
  }, async ({ name, mode: m, block: { type, ...data } }) => done(await send('POST', '/api/admin/snippets', { name, type, data, ...(m ? { mode: m } : {}) })))

  server.registerTool('update_snippet', {
    title: '修改內容範本',
    description: '修改範本的名稱、內容或模式，只帶要改的欄位（block 是整塊替換，類型不能變）。reference 範本會一起更新所有插入它的行程，先跟使用者確認。',
    inputSchema: { snippetId: id, name: z.string().min(1).optional(), mode: mode.optional(), block: block.optional() }
  }, async ({ snippetId, name, mode: m, block: input }) => {
    const all = await api('/api/admin/snippets')
    if (!all.ok) return failed(all, '讀取範本')
    const current = all.body.find(s => s.id === snippetId)
    if (!current) return fail(`找不到範本 #${snippetId}`)
    if (input && input.type !== current.type) return fail(`範本 #${snippetId} 是 ${current.type}，不能改成 ${input.type}`)
    const affected = current.mode === 'reference' ? await tripsUsingSnippet(snippetId) : []
    const data = { ...input }
    delete data.type
    return done(await send('PATCH', `/api/admin/snippets/${snippetId}`, { name, mode: m, ...(input ? { data } : {}) }), { alsoUpdatedTrips: affected })
  })

  server.registerTool('delete_snippet', {
    title: '刪除內容範本',
    description: '刪除內容範本。還有行程連動（reference）時會擋下，否則那些行程的內容會變成空白。刪除前先跟使用者確認。',
    annotations: { destructiveHint: true },
    inputSchema: { snippetId: id }
  }, async ({ snippetId }) => {
    const used = await tripsUsingSnippet(snippetId)
    if (used.length) return fail(`還有行程連動這個範本，刪掉會讓內容變空白：${used.map(t => `#${t.id} ${t.title}`).join('、')}`)
    return done(await send('DELETE', `/api/admin/snippets/${snippetId}`))
  })

  server.registerTool('add_block_from_snippet', {
    title: '插入內容範本',
    description: '把範本插入行程，放在最後面（順序用 reorder_blocks 調整）。',
    inputSchema: { tripId: id, snippetId: id }
  }, async ({ tripId, snippetId }) => done(await send('POST', `/api/admin/trips/${tripId}/blocks/from-snippet`, { snippetId }), tripLinks(tripId)))

  // ── 圖片庫 ──

  server.registerTool('list_media', {
    title: '瀏覽圖片庫',
    description: '列出圖片庫的圖片（新的在前），附上掛在哪些地點與景點。想看圖片內容用 view_media。',
    annotations: { readOnlyHint: true },
    inputSchema: {
      destinationId: id.optional().describe('只看掛在這個地點的'),
      spotId: id.optional().describe('只看掛在這個景點的'),
      unlinked: z.boolean().optional().describe('true 只看沒有掛地點也沒有掛景點的'),
      limit: z.number().int().min(1).max(100).optional().describe('預設 30'),
      offset: z.number().int().min(0).optional()
    }
  }, async ({ destinationId, spotId, unlinked, limit = 30, offset = 0 }) => {
    const r = await api('/api/admin/media')
    if (!r.ok) return failed(r, '讀取圖片庫')
    const hits = r.body.filter(m =>
      (!destinationId || m.destinations.some(d => d.id === destinationId))
      && (!spotId || m.spots.some(s => s.id === spotId))
      && (!unlinked || (!m.destinations.length && !m.spots.length)))
    return json({
      total: hits.length,
      images: hits.slice(offset, offset + limit).map(m => ({
        mediaId: m.id, src: m.url, uploadedAt: m.createdAt,
        destinations: m.destinations.map(d => ({ id: d.id, name: d.name })),
        spots: m.spots.map(s => ({ id: s.id, name: s.name }))
      })),
      ...(offset + limit < hits.length ? { nextOffset: offset + limit } : {})
    })
  })

  async function findMedia(mediaId) {
    const r = await api('/api/admin/media')
    return r.ok ? r.body.find(m => m.id === mediaId) : undefined
  }

  server.registerTool('view_media', {
    title: '看圖片',
    description: '看圖片庫裡的一張圖，換封面或大圖前先確認內容。',
    annotations: { readOnlyHint: true },
    inputSchema: { mediaId: id }
  }, async ({ mediaId }) => {
    const m = await findMedia(mediaId)
    if (!m) return fail(`找不到圖片 #${mediaId}`)
    const image = await imageContent(m.url, 800)
    if (!image) return fail(`圖片 #${mediaId} 讀取失敗`)
    return { content: [{ type: 'text', text: JSON.stringify({ mediaId, src: m.url, destinations: m.destinations.map(d => d.name), spots: m.spots.map(s => s.name) }) }, image] }
  })

  server.registerTool('update_media_links', {
    title: '設定圖片掛在哪些地點與景點',
    description: '設定圖片屬於哪些地點、景點，會出現在那些頁面的相簿。只帶要改的欄位，整組替換。',
    inputSchema: { mediaId: id, destinationIds: z.array(id).optional(), spotIds: z.array(id).optional() }
  }, async ({ mediaId, ...fields }) => done(await send('PATCH', `/api/admin/media/${mediaId}`, fields)))

  server.registerTool('delete_media', {
    title: '刪除圖片',
    description: '從圖片庫永久刪除一張圖（不能復原）。還在使用中會被擋下並說明用在哪裡。第一次呼叫會回傳這張圖，使用者同意後再帶 confirmed: true。',
    annotations: { destructiveHint: true },
    inputSchema: { mediaId: id, confirmed }
  }, async ({ mediaId, confirmed: ok }) => {
    if (ok) {
      const r = await send('DELETE', `/api/admin/media/${mediaId}`)
      return r.ok ? json({ executed: true, deletedMediaId: mediaId }) : failed(r, '刪除')
    }
    const m = await findMedia(mediaId)
    if (!m) return fail(`找不到圖片 #${mediaId}`)
    const preview = needConfirm({ mediaId, src: m.url, warning: '刪除後不能復原' })
    const image = await imageContent(m.url, 800)
    return image ? { content: [...preview.content, image] } : preview
  })
}
