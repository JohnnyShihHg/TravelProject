// 無穹旅行社 MCP 的工具定義，本機版（mcp/server.mjs，stdio）與 Cloudflare 上的遠端版
// （server/routes/mcp.ts，網頁版與手機版 AI 用）共用同一份，避免兩邊規則不一致。
//
// 這裡只是一層轉接：所有檢查（資料格式、id 是否存在、HTML 清洗、只能存草稿、防重複匯入）
// 都在網站的 API 裡做。刻意「沒有」發布、修改既有行程的工具：AI 只能建草稿，發布一定要人在後台按。
//
// 刻意寫成純 JS、不 import 任何套件：zod 由呼叫端傳進來，兩邊各自用自己的 node_modules。

/**
 * @param {object} opts
 * @param {typeof import('zod').z} opts.z
 * @param {(path: string, init?: RequestInit) => Promise<Response>} opts.request 打網站 API（path 以 / 開頭）
 * @param {string} opts.siteUrl 網站網址（產生給人點的連結用）
 * @param {boolean} opts.local true = 本機版（可以讀使用者電腦上的檔案）
 */
export function createSiteTools({ z, request, siteUrl, local }) {
  const abs = url => (url && url.startsWith('/') ? `${siteUrl}${url}` : url)
  const json = data => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] })
  const fail = message => ({ content: [{ type: 'text', text: message }], isError: true })
  const normCode = code => encodeURIComponent(code.trim().toUpperCase())

  async function api(path, init = {}) {
    const res = await request(path, init)
    if (res.status >= 300 && res.status < 400) {
      throw new Error(`網站要求登入（${res.status}），請確認 CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET 設定正確`)
    }
    const text = await res.text()
    let body
    try {
      body = text ? JSON.parse(text) : null
    } catch {
      body = text
    }
    return { ok: res.ok, status: res.status, body }
  }

  const postJson = (path, data) => api(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(data)
  })

  /** 站內圖片 → MCP 圖片內容（讓 AI 看得到圖） */
  async function imageContent(src, width) {
    const res = await request(`${src}${src.includes('?') ? '&' : '?'}w=${width}`)
    if (!res.ok) return null
    const bytes = new Uint8Array(await res.arrayBuffer())
    let binary = ''
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return { type: 'image', data: btoa(binary), mimeType: (res.headers.get('content-type') || 'image/webp').split(';')[0] }
  }

  const step1 = local
    ? `   - 使用者給了匯入代碼（格式 PDF-XXXXXX）→ 呼叫 get_import。
   - 使用者給了本機 PDF 檔案路徑 → 呼叫 ingest_pdf，它會在本機拆解、上傳，並回傳同樣格式的內容。`
    : `   - 使用者給了匯入代碼（格式 PDF-XXXXXX）→ 呼叫 get_import。
   - 使用者只在對話裡附了 PDF、沒有匯入代碼 → 請他先到 ${siteUrl}/admin/imports 上傳這份 PDF（手機瀏覽器也可以），拿到匯入代碼再給你。
     你沒辦法把對話裡的檔案交給這個工具，不先上傳的話行程會沒有圖片。`

  const instructions = `
這個 MCP 讓你把旅行社的行程 PDF 建成「無穹旅行社」網站上的行程草稿，也可以依使用者指示修改網站上既有的行程、景點與地點。

標準流程：
1. 取得 PDF 內容（依閱讀順序排好的文字段落與圖片，圖片已上傳到網站圖片庫）：
${step1}
   頁首頁尾（旅行社名稱、業務聯絡資訊、頁碼）已自動濾掉，列在 removedLines。
2. 呼叫 list_places 取得網站現有的地點、景點、主題標籤。
3. 依內容組出 import_trip 的資料。先用 dryRun: true 檢查，errors 一定要修正；warnings 也要逐條處理，不能處理的在回報裡告訴使用者。修好再正式送出。
4. 行程建好後呼叫 cleanup_import（帶同一個匯入代碼），刪掉這次上傳但沒用到的圖片，避免圖片庫堆滿用不到的整頁圖。
5. 回報給使用者：後台編輯與預覽連結、新建了哪些地點與景點、清掉幾張沒用到的圖片、warnings。

如果 PDF 是整頁圖片、幾乎沒有文字（例如投影片轉成的 PDF）：
- 用 view_page 逐頁看圖，直接從圖上讀文字${local ? '（能讀到 PDF 檔本身也可以直接看）' : ''}，不要只因為沒有文字段落就放棄，也不需要 OCR。
- 整頁投影片圖上已經印了文字，不要整張插進內文或當封面。需要照片時，用 crop_image 把投影片裡的實景照片裁出來
  （帶 importCode 與 page；座標是 0–1 的比例，只框照片本身，不要框到旁邊的文字或標題），裁好的圖用回傳的 src 與 mediaId。
- 一定要做第 4 步的 cleanup_import，整頁投影片圖才會被清掉。

內容規則：
- 業務姓名、電話、頁碼、旅行社名稱不要放進行程內文。
- 每一天放進 daily_itinerary 的一個 day：title 用當天路線；html 放當天介紹（<p>、<ul><li>、<strong>）；meals 與 hotel 分開填。
- 圖文順序要跟 PDF 一致：PDF 在某段介紹後面放了圖，就在當天 html 的同一個位置插入 <img src="圖片的 src" alt="圖說">（src 用 get_import 回傳的站內路徑，例如 /media/uploads/xxx.webp）。圖片下方的短句通常是圖說，放進 alt，不要重複寫成段落。
- 航班放 flight 區塊；團費、報名截止、費用包含與不包含放 richtext 區塊；行程總覽與特色放 highlights 區塊。
- 區塊順序：highlights → flight → daily_itinerary → richtext（費用說明）。
- 出團日期放 batches：日期 YYYY-MM-DD；priceFrom 是純數字（例如 39900）；priceInfo 是給人看的文字（報名截止日也寫在這裡）。
- PDF 沒寫的資訊不要自己編：沒有出發日期就整個省略 batches（不要用航班或猜測的日期），沒有團費就不要填 priceFrom、priceInfo。回報時告訴使用者哪些要到後台補。
- 封面（coverMediaId）挑最能代表行程的風景照；已經插在內文的圖不要再放進 galleryMediaIds。地圖、名片、純文字圖不要用。

地點與景點：
- 行程所在的國家與城市，網站沒有就放進 newDestinations 建立（slug 用英文，例如 vietnam、danang；城市的 parent 指向國家）。trip.destinationIds 第一個放主要城市。
  destinationIds 只放城市，不要同時放城市所屬的國家（麵包屑會自動帶出國家）；只有行程沒有對應的城市時才放國家。
- 從每日行程判斷主要景點（有獨立介紹段落的才算，餐廳、飯店、購物中心不算），網站沒有就放進 newSpots：
  description 用 PDF 的介紹文字改寫成 2～4 句；PDF 裡有這個景點的照片才填 coverMediaId，沒有就不要填，也不要拿不相干的圖充數。
  已存在的景點也可以放進 newSpots（同名或同 slug 會自動沿用），用來補上照片。
- 用 ref（自訂字串）在 trip.destinationIds、trip.spotIds、newSpots[].destination、spotCard.spotId 參照新建的地點景點；既有的直接用數字 id。
- 可以在 daily_itinerary 的天與天之間插入 spotCard（景點小卡），但同一個景點不要同時插圖又放小卡。
- 匯入的行程一律是草稿，你無法發布，也不要告訴使用者「已上線」。地點與景點會直接建立並公開，請提醒使用者到後台確認介紹文字。

修改網站上既有的資料（行程、梯次、內容區塊、景點、地點）：
- 先用 list_trips／get_trip 看現況，只改使用者要求的部分，其他欄位不要動。
- 行程狀態是 published（已發布）時，修改會立刻出現在前台：動手前先跟使用者說明要改什麼，確認後再改。草稿可以直接改。
- 你不能發布、下架、設為精選，也不能刪除行程；這些請使用者到後台操作。
- 內容區塊用 update_block 整塊替換：先從 get_trip 拿到該區塊目前的完整 data，改好需要的地方再整塊送回，不要漏掉沒改的天數或欄位。
- 拆分合併景點的做法：create_spot 建新的 → update_trip 換掉 spotIds（以及內文裡的景點小卡）→ 舊的沒有行程使用後才能 delete_spot。
- 刪除只能刪梯次、內容區塊、行程相簿裡的圖，以及沒有被使用的景點與地點（網站會擋下仍在使用中的）。刪除前跟使用者確認。
- 改完回報改了哪些地方，附上後台預覽連結。
`.trim()

  /** 匯入作業 → 給 AI 看的格式：依頁、依順序的文字與圖片 */
  async function loadImport(code) {
    const r = await api(`/api/admin/imports/${normCode(code)}`)
    if (!r.ok) return { error: r.body?.statusMessage || `找不到匯入代碼 ${code}` }
    const d = r.body
    return {
      code: d.code,
      sourceName: d.sourceName,
      existingTrip: d.trip ? { ...d.trip, editUrl: `${siteUrl}/admin/trips/${d.trip.id}` } : null,
      removedLines: d.content?.removedLines ?? [],
      pages: d.content?.pages ?? null,
      images: d.images.map(i => ({ mediaId: i.mediaId, page: i.page, src: i.url })),
      // 沒有拆解內容的舊匯入作業（只有圖片）：AI 需要另外讀 PDF 本身
      note: d.content ? undefined : '這個匯入作業沒有文字內容，請用 view_page 看圖，或向使用者索取 PDF 本身'
    }
  }

  const meals = z.object({
    breakfast: z.string().optional(),
    lunch: z.string().optional(),
    dinner: z.string().optional()
  })

  const flightLeg = z.object({
    label: z.string().describe('去程／回程'),
    date: z.string().describe('YYYY-MM-DD'),
    airline: z.string().describe('航空公司與航班，例如「長榮航空 BR383」'),
    fromCode: z.string().optional().describe('IATA 代碼，例如 TPE'),
    fromName: z.string().optional(),
    toCode: z.string().optional(),
    toName: z.string().optional(),
    departTime: z.string().optional().describe('HH:mm'),
    arriveTime: z.string().optional().describe('HH:mm'),
    duration: z.string().optional().describe('例如「2小時55分」')
  })

  const placeRef = z.union([z.number().int().positive(), z.string().min(1)])
    .describe('既有的用數字 id；這次新建的用 newDestinations／newSpots 裡的 ref')

  const block = z.discriminatedUnion('type', [
    z.object({ type: z.literal('highlights'), html: z.string().describe('行程總覽與特色 HTML') }),
    z.object({ type: z.literal('richtext'), html: z.string().describe('一般說明 HTML，例如費用說明') }),
    z.object({ type: z.literal('flight'), legs: z.array(flightLeg).min(1) }),
    z.object({
      type: z.literal('daily_itinerary'),
      items: z.array(z.discriminatedUnion('kind', [
        z.object({
          kind: z.literal('day'),
          day: z.number().int().positive(),
          title: z.string().describe('當天路線，例如「峴港 → 會安古鎮」'),
          html: z.string().describe('當天介紹 HTML，可依 PDF 順序插入 <img src="/media/..." alt="圖說">'),
          meals: meals.optional(),
          hotel: z.string().optional()
        }),
        z.object({
          kind: z.literal('spotCard'),
          spotId: placeRef,
          caption: z.string().optional(),
          imageMediaId: z.number().int().positive().optional()
        })
      ])).min(1)
    })
  ])

  function register(server) {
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
        spots: s.body.map(x => ({ id: x.id, name: x.name, destination: x.destinationName })),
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
          description: z.string().optional().describe('2～4 句的景點介紹，改寫自 PDF'),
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
          spotIds: z.array(placeRef).optional()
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


    // ── 修改既有資料 ──────────────────────────────────────────────
    // 都是打後台既有的 API；刻意不提供 status、isFeatured、rank（發布與首頁排序由人決定）與刪除行程。

    const tripLinks = id => ({ editUrl: `${siteUrl}/admin/trips/${id}`, previewUrl: `${siteUrl}/admin/trips/${id}/preview` })
    const send = (method, path, data) => api(path, {
      method,
      ...(data === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) })
    })
    const done = (r, extra) => r.ok ? json({ ...(typeof r.body === 'object' && r.body ? r.body : {}), ...extra }) : fail(r.body?.statusMessage || `操作失敗（${r.status}）`)
    const pick = (obj, keys) => Object.fromEntries(keys.filter(k => obj[k] !== undefined).map(k => [k, obj[k]]))
    const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '格式必須是 YYYY-MM-DD')

    async function loadTrip(tripId) {
      const r = await api(`/api/admin/trips/${tripId}`)
      return r.ok ? r.body : null
    }

    server.registerTool('list_trips', {
      title: '列出行程',
      description: '列出網站所有行程（id、標題、狀態、天數、地點），用來找到使用者說的是哪一個行程。',
      annotations: { readOnlyHint: true },
      inputSchema: {}
    }, async () => {
      const r = await api('/api/admin/trips')
      if (!r.ok) return fail(`讀取失敗（${r.status}）`)
      return json(r.body.map(t => ({
        id: t.id,
        title: t.title,
        status: t.status,
        days: t.days,
        destinations: (t.destinations ?? []).map(d => d.name),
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
        title: t.title,
        summary: t.summary,
        days: t.days,
        slug: t.slug,
        seoTitle: t.seoTitle,
        seoDescription: t.seoDescription,
        tagNames: (t.tags ?? []).map(x => x.name),
        destinations: (t.destinations ?? []).map(d => ({ id: d.id, name: d.name, type: d.type, parent: d.parent?.name ?? null, isPrimary: d.isPrimary })),
        spots: (t.spots ?? []).map(x => ({ id: x.id, name: x.name, destinationId: x.destinationId })),
        images: (t.images ?? []).map(i => ({ mediaId: i.mediaId, isCover: i.isCover, src: i.url })),
        blocks: (t.blocks ?? []).map(b => ({ blockId: b.id, type: b.type, data: b.data })),
        batches: (t.batches ?? []).map(b => ({ batchId: b.id, ...pick(b, ['departureDate', 'returnDate', 'flightInfo', 'meetingPoint', 'priceInfo', 'priceFrom', 'groupSize']) })),
        ...tripLinks(t.id)
      })
    })

    server.registerTool('update_trip', {
      title: '修改行程基本資料',
      description: '修改行程的標題、摘要、天數、網址代稱、SEO、主題標籤、地點、景點。只帶要改的欄位；destinationIds、spotIds、tagNames 是整組替換（要保留的也要帶上）。不能改發布狀態。',
      inputSchema: {
        tripId: z.number().int().positive(),
        title: z.string().optional(),
        summary: z.string().optional(),
        days: z.number().int().min(1).max(60).optional(),
        slug: z.string().optional().describe('小寫英數與連字號'),
        seoTitle: z.string().optional(),
        seoDescription: z.string().optional(),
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

    /** 景點小卡：get_trip 讀出來會帶 spot 的展開資料，寫回時拿掉；沒有 id 的補一個 */
    function cleanBlockData(type, data) {
      if (type !== 'daily_itinerary' || !Array.isArray(data.items)) return data
      return {
        ...data,
        items: data.items.map((it, i) => {
          if (it.kind !== 'spotCard') return it
          const rest = { ...it }
          delete rest.spot
          return { ...rest, id: rest.id || `mcp-${Date.now().toString(36)}-${i}` }
        })
      }
    }

    server.registerTool('update_block', {
      title: '修改內容區塊',
      description: '整塊替換一個內容區塊（行程總覽、航班、每日行程、說明文字）。先用 get_trip 拿到目前的 data，改好後整塊送回；區塊類型不能變。每日行程的景點小卡 spotId 要用數字 id。',
      inputSchema: {
        tripId: z.number().int().positive(),
        blockId: z.number().int().positive(),
        block
      }
    }, async ({ tripId, blockId, block: input }) => {
      const t = await loadTrip(tripId)
      const current = t?.blocks?.find(b => b.id === blockId)
      if (!current) return fail(`行程 #${tripId} 沒有區塊 #${blockId}`)
      if (current.type !== input.type) return fail(`區塊 #${blockId} 是 ${current.type}，不能改成 ${input.type}`)
      const { type, ...data } = input
      const bad = (data.items ?? []).find(it => it.kind === 'spotCard' && typeof it.spotId !== 'number')
      if (bad) return fail('景點小卡的 spotId 要用數字 id（新景點先用 create_spot 建立）')
      const r = await send('PATCH', `/api/admin/blocks/${blockId}`, { data: cleanBlockData(type, data) })
      return done(r, tripLinks(tripId))
    })

    server.registerTool('add_block', {
      title: '新增內容區塊',
      description: '在行程最後面新增一個內容區塊。',
      inputSchema: { tripId: z.number().int().positive(), block }
    }, async ({ tripId, block: input }) => {
      const { type, ...data } = input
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

    const batchFields = {
      departureDate: dateStr.optional(),
      returnDate: dateStr.optional(),
      flightInfo: z.string().optional(),
      meetingPoint: z.string().optional(),
      priceInfo: z.string().optional().describe('給人看的價格文字'),
      priceFrom: z.number().int().positive().optional().describe('純數字團費，例如 39900'),
      groupSize: z.number().int().positive().optional().describe('成團人數')
    }
    const todayTw = () => new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)

    server.registerTool('add_batch', {
      title: '新增出團梯次',
      description: '幫行程新增一個出團梯次。日期一定要是使用者或 PDF 給的，不要自己猜。',
      inputSchema: { tripId: z.number().int().positive(), ...batchFields, departureDate: dateStr, returnDate: dateStr }
    }, async ({ tripId, ...fields }) => {
      if (fields.departureDate < todayTw()) return fail(`出發日期 ${fields.departureDate} 已經過了`)
      return done(await send('POST', `/api/admin/trips/${tripId}/batches`, fields), tripLinks(tripId))
    })

    server.registerTool('update_batch', {
      title: '修改出團梯次',
      description: '修改梯次的日期、價格、集合地點等，只帶要改的欄位。',
      inputSchema: { tripId: z.number().int().positive(), batchId: z.number().int().positive(), ...batchFields }
    }, async ({ tripId, batchId, ...fields }) => {
      const t = await loadTrip(tripId)
      if (!t?.batches?.some(b => b.id === batchId)) return fail(`行程 #${tripId} 沒有梯次 #${batchId}`)
      if (fields.departureDate && fields.departureDate < todayTw()) return fail(`出發日期 ${fields.departureDate} 已經過了`)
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

    const destFields = {
      name: z.string().optional(),
      slug: z.string().optional().describe('英文網址代稱'),
      description: z.string().optional(),
      coverMediaId: z.number().int().positive().optional()
    }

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
      description: '修改國家或城市的名稱、網址代稱、介紹、封面，或城市所屬的國家。只帶要改的欄位。',
      inputSchema: { destinationId: z.number().int().positive(), ...destFields, parentId: z.number().int().positive().optional().describe('城市所屬的國家') }
    }, async ({ destinationId, ...fields }) => done(await send('PATCH', `/api/admin/destinations/${destinationId}`, fields)))

    server.registerTool('delete_destination', {
      title: '刪除地點',
      description: '刪除沒有任何城市、景點、行程使用的地點（還在使用中會被擋下）。刪除前先跟使用者確認。',
      annotations: { destructiveHint: true },
      inputSchema: { destinationId: z.number().int().positive() }
    }, async ({ destinationId }) => done(await send('DELETE', `/api/admin/destinations/${destinationId}`)))

    const spotFields = {
      name: z.string().optional(),
      slug: z.string().optional().describe('英文網址代稱'),
      destinationId: z.number().int().positive().optional().describe('所在地點，盡量用城市'),
      description: z.string().optional().describe('2～4 句的景點介紹'),
      address: z.string().optional(),
      coverMediaId: z.number().int().positive().optional()
    }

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

    server.registerPrompt('import_trip_from_pdf', {
      title: '從 PDF 匯入行程',
      description: '把行程 PDF 建成網站行程草稿的標準步驟',
      argsSchema: {
        importCode: z.string().optional().describe('後台「匯入 PDF」產生的代碼'),
        ...(local ? { pdfPath: z.string().optional().describe('本機 PDF 檔路徑（沒有匯入代碼時）') } : {})
      }
    }, ({ importCode, pdfPath }) => ({
      messages: [{
        role: 'user',
        content: {
          type: 'text',
          text: `${instructions}\n\n請依照上面的流程建立行程草稿。${importCode ? `匯入代碼：${importCode}` : pdfPath ? `PDF 檔案：${pdfPath}` : '請先問我匯入代碼或 PDF 檔案路徑。'}`
        }
      }]
    }))
  }

  return { instructions, register, api, loadImport, json, fail, abs }
}
