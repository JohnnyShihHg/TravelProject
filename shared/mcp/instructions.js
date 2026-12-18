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
}
