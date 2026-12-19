/**
 * MCP 系統說明文字產生器（純 JS，無外部相依）。
 *
 * @param {{ siteUrl: string, local: boolean }} opts
 * @returns {string}
 */
export function createInstructions({ siteUrl, local }) {
  const step1 = local
    ? `   - 使用者給了匯入代碼（格式 PDF-XXXXXX）→ 呼叫 get_import。
   - 使用者給了本機 PDF 檔案路徑 → 呼叫 ingest_pdf，它會在本機拆解、上傳，並回傳同樣格式的內容。`
    : `   - 使用者給了匯入代碼（格式 PDF-XXXXXX）→ 呼叫 get_import。
   - 使用者只在對話裡附了 PDF、沒有匯入代碼 → 請他先到 ${siteUrl}/admin/imports 上傳這份 PDF（手機瀏覽器也可以），拿到匯入代碼再給你。
     你沒辦法把對話裡的檔案交給這個工具，不先上傳的話行程會沒有圖片。`

  return `
這個 MCP 讓你把旅行社的行程 PDF 建成「無穹旅行社」網站上的行程草稿，也可以依使用者指示修改網站上既有的行程、景點與地點。

標準流程：
1. 取得 PDF 內容（依閱讀順序排好的文字段落與圖片，圖片已上傳到網站圖片庫）：
${step1}
   頁首頁尾（旅行社名稱、業務聯絡資訊、頁碼）已自動濾掉，列在 removedLines。
2. 呼叫 list_places 取得網站現有的地點、景點、主題標籤。
3. 依內容組出 import_trip 的資料。先用 dryRun: true 檢查，errors 一定要修正；warnings 也要逐條處理，不能處理的在回報裡告訴使用者。修好再正式送出。
4. 行程建好後呼叫 cleanup_import（帶同一個匯入代碼），刪掉這次上傳但沒用到的圖片，避免圖片庫堆滿用不到的整頁圖。
5. 回報給使用者：後台編輯與預覽連結、新建了哪些地點與景點、清掉幾張沒用到的圖片、warnings。

如果 PDF 是整頁圖片、幾乎沒有文字，或有部分頁面文字明顯不完整（例如投影片轉成的 PDF、圖文海報）：
- 用 view_page 逐頁看圖，直接從圖上補齊所有文字${local ? '（能讀到 PDF 檔本身也可以直接看）' : ''}，不要只因為文字層少就跳過內容，也不需要 OCR。
- 整頁投影片圖上已經印了文字，不要整張插進內文或當封面。需要照片時，用 crop_image 把投影片裡的實景照片裁出來
  （帶 importCode 與 page；座標是 0–1 的比例，只框照片本身，不要框到旁邊的文字或標題），裁好的圖用回傳的 src 與 mediaId。
- 一定要做第 4 步的 cleanup_import，整頁投影片圖才會被清掉。

內容規則（重要：完整保留 PDF 資訊，不要過度濃縮）：
- 業務姓名、電話、頁碼、旅行社名稱不要放進行程內文。
- 嚴禁把 PDF 裡的行程與景點介紹大幅縮寫或刪減：PDF 中對景點特色、歷史、風景、體驗活動、行程亮點與注意事項的實質內容都要完整保留並順暢整理，不要把幾千字濃縮成幾百字。
- 每一天放進 daily_itinerary 的一個 day：
  - title：當天路線（例如「峴港 → 巴拿山 → 會安古鎮」）。
  - spotIds：當天造訪的所有景點，依實際路線順序填入（既有景點填數字 id，新建景點放進 newSpots 並填 ref）。前台每一天會自動在上方顯示「景點路線（A → B → C）」，並在下方自動列出每個景點的照片與完整介紹。
  - html：放當天的行程概要、交通移動、時間安排、特色體驗與注意事項（<p>、<ul><li>、<strong>），不要把已經放進景點 description 的介紹再整段重複貼在 html 裡。如果 PDF 有不屬於特定景點的實景照，可在 html 對應位置插入 <img src="圖片的 src" alt="圖說">（src 用 get_import 回傳的站內路徑，例如 /media/uploads/xxx.webp）；圖片下方的短句通常是圖說，放進 alt，不要重複寫成段落。
  - meals 與 hotel 分開填。
- 航班放 flight 區塊；團費、報名截止、費用包含與不包含放 richtext 區塊；行程總覽與特色放 highlights 區塊（完整保留 PDF 裡的亮點條目，不要只剩一兩句）。
- 區塊順序：highlights → flight → daily_itinerary → richtext（費用說明）。
- 出團日期放 batches：日期 YYYY-MM-DD；priceFrom 是純數字（例如 39900）；priceInfo 是給人看的文字（報名截止日也寫在這裡）。
- PDF 沒寫的資訊不要自己編：沒有出發日期就整個省略 batches（不要用航班或猜測的日期），沒有團費就不要填 priceFrom、priceInfo。回報時告訴使用者哪些要到後台補。
- 封面（coverMediaId）挑最能代表行程的風景照；已經插在內文的圖不要再放進 galleryMediaIds。地圖、名片、純文字圖不要用。

地點與景點（務必完整擷取並綁定到每一天）：
- 行程所在的國家與城市，網站沒有就放進 newDestinations 建立（slug 用英文，例如 vietnam、danang；城市的 parent 指向國家）。trip.destinationIds 第一個放主要城市。
  destinationIds 只放城市，不要同時放城市所屬的國家（麵包屑會自動帶出國家）；只有行程沒有對應的城市時才放國家。
- 從每一天的路線標題與內文中，完整找出所有造訪的觀光景點、古蹟、自然景觀、博物館、老街與文化體驗點（僅排除純餐廳、飯店、機場轉機、購物站）：
  - 先對照 list_places 的既有景點（同時核對名稱與所在地點 destination）：確定是同一個景點就直接用它的數字 id；若網站上沒有，就放進 newSpots 建立。
  - 若已有同名景點但所在地點不同（dryRun 會擋下並報錯）：確定是同一個景點就改用既有數字 id；若是不同地區的同名景點（例如不同城市的「白沙湖」），請換一個帶地區的 slug 並在名稱加上地區區分（例如「喀什白沙湖」）。同名但不同國家的城市同理。
  - newSpots[].description：**完整保留 PDF 裡該景點的介紹內容與特色細節**（不再限 2～4 句，可分段換行）；如果 PDF 當天路線有提到該景點但沒有長段介紹，也請依 PDF 脈絡寫出 1～2 句簡述，不要留空。
  - PDF 裡有這個景點的照片才填 coverMediaId（其餘照片放 mediaIds），沒有就不要填，也不要拿不相干的圖充數。
  - 已存在的景點若要補照片（且所在地點一致），也可以放進 newSpots 沿用，或匯入後用 update_spot 補完整介紹與照片。
- 景點綁定方式：
  - 每天的 day.spotIds 必填當天造訪的所有景點（依路線順序）；trip.spotIds 同步列入整趟行程的所有景點（系統也會自動合併每天的 day.spotIds）。只填 trip.spotIds 不夠：沒綁到某一天的景點，前台不會出現卡片，dryRun 會列出來，請補到造訪當天。
  - 用 ref（自訂字串）在 trip.destinationIds、trip.spotIds、day.spotIds、newSpots[].destination 參照新建的地點與景點；既有的直接用數字 id。
  - 既然每天已經用 day.spotIds 自動呈現景點照片與完整介紹，**不需要再額外穿插 spotCard**（避免重複顯示）。
- 匯入的行程一律是草稿，你無法發布，也不要告訴使用者「已上線」。地點與景點會直接建立並公開，請提醒使用者到後台確認介紹文字。

修改網站上既有的資料（行程、梯次、內容區塊、景點、地點）：
- 先用 list_trips／get_trip 看現況，只改使用者要求的部分，其他欄位不要動。
- 行程狀態是 published（已發布）時，修改會立刻出現在前台：動手前先跟使用者說明要改什麼，確認後再改。草稿可以直接改。
- 你不能發布、下架、設為精選，也不能刪除行程；這些請使用者到後台操作。
- 內容區塊用 update_block 整塊替換：先從 get_trip 拿到該區塊目前的完整 data，改好需要的地方再整塊送回，不要漏掉沒改的天數或欄位。
- 拆分合併景點的做法：create_spot 建新的 → update_trip 換掉 spotIds，並用 update_block 更新每日行程裡的 day.spotIds（或舊有的景點小卡）→ 舊的沒有行程使用後才能 delete_spot。
- 刪除只能刪梯次、內容區塊、行程相簿裡的圖，以及沒有被使用的景點與地點（網站會擋下仍在使用中的）。刪除前跟使用者確認。
- 改完回報改了哪些地方，附上後台預覽連結。
`.trim()
}
