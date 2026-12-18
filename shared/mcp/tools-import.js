/**
 * PDF 匯入與圖片裁切／清理相關 MCP 工具（純 JS，無外部相依）。
 */

export function registerImportTools(server, {
  z,
  schemas,
  api,
  postJson,
  loadImport,
  imageContent,
  normCode,
  json,
  fail,
  abs
}) {
  const { placeRef, block } = schemas

  server.registerTool('list_places', {
    annotations: { readOnlyHint: true },
    title: '列出地點、景點與主題標籤',
    description: '取得網站現有的地點（國家／城市）、景點與主題標籤。建立行程時只能使用這裡的 id 與名稱。',
    inputSchema: {}
  }, async () => {
    const [d, s, t] = await Promise.all([
      api('/api/admin/destinations'),
      api('/api/admin/spots'),
      api('/api/admin/tags')
    ])
    if (!d.ok || !s.ok || !t.ok) return fail(`讀取失敗：${JSON.stringify([d.status, s.status, t.status])}`)
    const byId = new Map(d.body.map(x => [x.id, x]))
    return json({
      destinations: d.body.map(x => ({
        id: x.id, name: x.name, type: x.type, parent: x.parentId ? byId.get(x.parentId)?.name ?? null : null
      })),
      spots: s.body.map(x => ({
        id: x.id, name: x.name, destinationId: x.destinationId ?? null, destination: x.destinationName
      })),
      tagNames: t.body.map(x => x.name)
    })
  })

  server.registerTool('get_import', {
    annotations: { readOnlyHint: true },
    title: '讀取 PDF 匯入內容',
    description: '用匯入代碼（PDF-XXXXXX）取得 PDF 依閱讀順序拆出的文字段落與圖片。圖片已在網站圖片庫，回傳 mediaId 與站內路徑 src（插入內文時直接用 src）。若已經建過行程也會一併回傳。',
    inputSchema: { code: z.string().describe('匯入代碼，例如 PDF-MQET62') }
  }, async ({ code }) => {
    const result = await loadImport(code)
    return result.error ? fail(result.error) : json(result)
  })

  server.registerTool('view_page', {
    annotations: { readOnlyHint: true },
    title: '看 PDF 某一頁的圖',
    description: '回傳匯入作業某一頁的圖片（讓你直接看圖）與該頁的文字段落。純圖片的 PDF（投影片）用它逐頁讀內容、找要裁切的照片。',
    inputSchema: {
      importCode: z.string().describe('匯入代碼，格式 PDF-XXXXXX'),
      page: z.number().int().positive().describe('第幾頁')
    }
  }, async ({ importCode, page }) => {
    const data = await loadImport(importCode)
    if (data.error) return fail(data.error)
    const images = data.images.filter(i => i.page === page)
    const texts = (data.pages?.find(p => p.page === page)?.items ?? []).filter(it => it.type === 'text').map(it => it.text)
    if (!images.length && !texts.length) return fail(`第 ${page} 頁沒有圖片也沒有文字`)
    const content = [{
      type: 'text',
      text: JSON.stringify({ page, text: texts, images: images.map(i => ({ mediaId: i.mediaId, src: i.src })) }, null, 2)
    }]
    for (const img of images) {
      const c = await imageContent(img.src, 1200)
      if (c) content.push({ type: 'text', text: `mediaId ${img.mediaId}：` }, c)
    }
    return { content }
  })

  server.registerTool('crop_image', {
    title: '裁切圖片',
    description: '從網站圖片庫的一張圖（例如整頁投影片）裁出一塊，存成新圖片並回傳 mediaId 與 src；原圖不變。座標用 0–1 的比例：x、y 是左上角，width、height 是寬高。回傳裁好的縮圖讓你確認，框歪了就重裁（沒用到的會在 cleanup_import 時清掉）。',
    inputSchema: {
      mediaId: z.number().int().positive().describe('要裁的原圖 mediaId'),
      x: z.number().min(0).max(1),
      y: z.number().min(0).max(1),
      width: z.number().gt(0).max(1),
      height: z.number().gt(0).max(1),
      importCode: z.string().optional().describe('匯入代碼（有的話一定要帶，cleanup_import 才清得到沒用到的裁切圖）'),
      page: z.number().int().positive().optional().describe('原圖在 PDF 的第幾頁')
    }
  }, async ({ mediaId, x, y, width, height, importCode, page }) => {
    const r = await postJson(`/api/admin/media/${mediaId}/crop`, { x, y, width, height })
    if (!r.ok) return fail(r.body?.statusMessage || `裁切失敗（${r.status}）`)
    if (importCode) {
      const link = await postJson(`/api/admin/imports/${normCode(importCode)}/media`, { mediaId: r.body.id, page })
      if (!link.ok) return fail(`已裁好（mediaId ${r.body.id}），但記錄到匯入作業失敗：${link.body?.statusMessage}`)
    }
    const preview = await imageContent(r.body.url, 400)
    return {
      content: [
        { type: 'text', text: JSON.stringify({ mediaId: r.body.id, src: r.body.url, width: r.body.width, height: r.body.height }, null, 2) },
        ...(preview ? [preview] : [])
      ]
    }
  })

  server.registerTool('cleanup_import', {
    annotations: { destructiveHint: true },
    title: '清除匯入時沒用到的圖片',
    description: '行程建立後呼叫：刪掉這個匯入代碼上傳、但網站上沒有任何地方使用的圖片（行程內文、封面、相簿、景點、地點、首頁圖都算使用中）。行程還沒建立時會被拒絕。可先用 dryRun: true 看會刪哪些。',
    inputSchema: {
      importCode: z.string().describe('匯入代碼，格式 PDF-XXXXXX'),
      dryRun: z.boolean().optional().describe('true 只列出會刪除的圖片，不實際刪除')
    }
  }, async ({ importCode, dryRun }) => {
    const r = await postJson(`/api/admin/imports/${normCode(importCode)}/cleanup`, { dryRun: !!dryRun })
    if (!r.ok) return fail(r.body?.statusMessage || `清理失敗（${r.status}）`)
    return json({ ...r.body, removed: r.body.removed.map(m => ({ ...m, url: abs(m.url) })) })
  })

  server.registerTool('import_trip', {
    title: '建立行程草稿',
    description: '一次建立完整行程（基本資料、圖片、內容區塊、出團梯次），一律存成草稿。請先用 dryRun: true 檢查，沒有 errors 再正式送出。同一個匯入代碼只能建立一次行程。',
    inputSchema: {
      dryRun: z.boolean().describe('true 只檢查不寫入'),
      importCode: z.string().optional().describe('匯入代碼（有的話一定要帶，用來防止重複建立）'),
      newDestinations: z.array(z.object({
        ref: z.string().describe('自訂參照名稱，例如 vietnam'),
        name: z.string(),
        slug: z.string().describe('英文網址代稱，例如 danang'),
        type: z.enum(['country', 'city']),
        parent: placeRef.optional().describe('城市所屬的國家'),
        description: z.string().optional()
      })).optional().describe('網站還沒有的地點；同名或同 slug 已存在時會沿用'),
      newSpots: z.array(z.object({
        ref: z.string().describe('自訂參照名稱，例如 ba-na-hills'),
        name: z.string(),
        slug: z.string().describe('英文網址代稱'),
        destination: placeRef.optional(),
        description: z.string().optional().describe('完整的景點介紹，保留 PDF 裡的全部介紹內容、特色與體驗細節（不要濃縮成兩三句，可分段換行）'),
        address: z.string().optional(),
        coverMediaId: z.number().int().positive().optional().describe('PDF 裡有這個景點的照片才填'),
        mediaIds: z.array(z.number().int().positive()).optional().describe('這個景點的其他照片')
      })).optional().describe('網站還沒有的景點；已存在時沿用並補上照片'),
      trip: z.object({
        title: z.string(),
        summary: z.string().describe('一兩句話的行程摘要，會顯示在列表卡片上'),
        days: z.number().int().min(1).max(60),
        slug: z.string().optional().describe('網址代稱，小寫英數與連字號，例如 danang-hoian-5d；省略會自動產生'),
        seoTitle: z.string().optional(),
        seoDescription: z.string().optional(),
        tagNames: z.array(z.string()).optional().describe('只能用 list_places 的 tagNames'),
        destinationIds: z.array(placeRef).optional().describe('第一個是主要地點'),
        spotIds: z.array(placeRef).optional().describe('整趟行程造訪的所有景點（依序涵蓋每天 day.spotIds 裡的景點；系統也會自動合併每天的 spotIds）')
      }),
      coverMediaId: z.number().int().positive().optional(),
      galleryMediaIds: z.array(z.number().int().positive()).optional().describe('行程相簿，不含封面與已插在內文的圖'),
      blocks: z.array(block).min(1),
      batches: z.array(z.object({
        departureDate: z.string().describe('YYYY-MM-DD'),
        returnDate: z.string().describe('YYYY-MM-DD'),
        flightInfo: z.string().optional(),
        meetingPoint: z.string().optional(),
        priceInfo: z.string().optional().describe('給人看的價格文字'),
        priceFrom: z.number().int().positive().optional().describe('純數字團費，例如 39900'),
        groupSize: z.number().int().positive().optional().describe('成團人數')
      })).optional()
    }
  }, async (input) => {
    const r = await postJson('/api/admin/trips/import', input)
    if (r.status === 409) return fail(r.body?.statusMessage || '這份 PDF 已經建立過行程')
    if (r.status === 422) return json({ ok: false, ...r.body?.data, message: r.body?.statusMessage })
    if (!r.ok) return fail(r.body?.statusMessage || `匯入失敗（${r.status}）`)
    if (r.body.dryRun) return json(r.body)
    return json({
      ...r.body,
      editUrl: abs(r.body.editUrl),
      previewUrl: abs(r.body.previewUrl),
      note: '行程已建立為草稿，請使用者到後台檢查後自行發布；新建的地點與景點已公開，請提醒使用者確認介紹文字。接著呼叫 cleanup_import 清掉沒用到的圖片'
    })
  })
}
