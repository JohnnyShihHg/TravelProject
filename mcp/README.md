# 無穹旅行社 MCP

讓 AI 把行程 PDF 建成網站上的行程**草稿**，並管理網站內容（價格、上下架、標籤、首頁大圖等）。有兩個版本，工具與規則共用同一份（`shared/mcp/tools.js`）：

| 版本 | 給誰用 | 位置 |
|---|---|---|
| 本機版 | Claude Code、Claude Desktop、Codex、Cursor（裝在自己電腦上） | `mcp/server.mjs` |
| 遠端版 | 網頁版、手機版 AI（claude.ai 網頁與 App 的自訂連接器等） | 網站的 `/mcp`（`server/routes/mcp.ts`） |

## 使用流程

PDF 會被拆成「依閱讀順序排好的文字段落＋圖片」（頁首頁尾自動濾掉），圖片上傳到網站圖片庫（正式站是 R2），AI 照這個順序寫每日行程，圖文位置就跟 PDF 一致。拆解邏輯在 `shared/pdf/layout.js`，兩條路線共用，結果完全一樣。

**本機 AI（Claude Code、Claude Desktop、Cursor）**：直接給 AI PDF 的檔案路徑，例如「把 ~/Downloads/峴港五日.pdf 建成行程」。MCP 的 `ingest_pdf` 會在你的電腦上拆解並上傳，不用開後台。

**網頁版、手機版 AI**：網頁版的 AI 沒辦法把對話裡的 PDF 檔交給遠端 MCP，所以要先到後台「匯入 PDF」（`/admin/imports`，手機瀏覽器也可以）上傳，拿到匯入代碼（例如 `PDF-4QSV27`），再跟 AI 說「建立 PDF-4QSV27」。後台也可以勾掉不要的圖（例如名片）。

**純圖片的 PDF（投影片）**：兩個版本都一樣，AI 用 `view_page` 逐頁看圖讀內容，再用 `crop_image` 把投影片裡的實景照片裁出來用，裁切在網站上做（正式站用 Cloudflare Images），不需要使用者電腦上的任何工具。

兩條路線之後都一樣：AI 對照網站現有的地點、景點，沒有的就新建，最後建立行程草稿並回傳後台預覽連結。你檢查後自己按發布。

- 行程一律是**草稿**；新建的**地點與景點會直接公開**，介紹文字由 AI 改寫自 PDF，請到後台確認。
- 景點只有在 PDF 裡確實有它的照片時才會掛封面。
- 圖片會掛到對應的景點與地點，景點頁、地點頁相簿自動出現，之後其他行程也能重複使用。
- 同一份 PDF（檔案內容相同）不會重複上傳、也不會建出第二個行程；同名或同代稱的地點景點會沿用既有的。

## 工具

| 工具 | 用途 |
|---|---|
| `ingest_pdf` | （本機）讀本機 PDF，拆解、上傳圖片，建立匯入作業 |
| `get_import` | 用匯入代碼取得依順序的文字與圖片 |
| `list_places` | 網站現有的地點、景點、主題標籤 |
| `view_page` | 看匯入作業某一頁的圖（AI 直接看圖）與文字 |
| `crop_image` | 從一張圖裁出一塊存成新圖（純圖片 PDF 裁照片用），回傳縮圖讓 AI 確認 |
| `upload_image` | （本機）上傳單張本機圖片 |
| `list_trips`、`get_trip` | 列出行程、讀取一個行程的完整內容（區塊、梯次都帶 id） |
| `update_trip` | 改行程標題、摘要、天數、SEO、卡片標籤（熱銷中…）、首頁精選、排序、主題標籤、地點、景點 |
| `set_trip_status` | 上架或下架（先預覽，確認後才執行） |
| `delete_trip` | 刪除草稿行程（先預覽，確認後才執行；上架中的要先下架） |
| `update_batches` | 一次修改多個梯次，例如批次調價（先列修改前後對照，確認後才執行） |
| `update_trip_images` | 設封面、加入或移出相簿 |
| `add_block`、`update_block`、`delete_block`、`reorder_blocks` | 新增、整塊替換、刪除、排序內容區塊 |
| `add_batch`、`update_batch`、`delete_batch` | 出團梯次（不接受已經過去的出發日期） |
| `create_destination`、`update_destination`、`delete_destination` | 地點（刪除只限沒有被使用的） |
| `create_spot`、`update_spot`、`delete_spot` | 景點（刪除只限沒有行程使用的） |
| `list_tags`、`create_tag`、`update_tag`、`delete_tag` | 主題標籤（親子、蜜月…；刪除只限沒有行程使用的） |
| `get_hero`、`update_hero` | 各頁最上方的大圖、首頁標題與社群分享圖 |
| `list_snippets`、`create_snippet`、`update_snippet`、`delete_snippet`、`add_block_from_snippet` | 可重複使用的內容範本 |
| `list_media`、`view_media`、`update_media_links`、`delete_media` | 圖片庫（刪除只限沒有使用中的，先預覽再執行） |
| `list_changes`、`undo_change` | 查看修改紀錄、復原一次修改（先預覽再執行；圖片刪除不能復原） |
| `import_trip` | 一次建立行程（可同時新建地點、景點），先 `dryRun: true` 檢查再正式送出 |
| `cleanup_import` | 行程建好後，刪掉這次匯入上傳、但網站上沒有任何地方用到的圖片（例如純圖片 PDF 的整頁投影片） |

上下架、刪除行程、批次調價、刪除圖片、復原修改都是兩段式：第一次呼叫只回傳預覽，使用者同意後 AI 再帶 `confirmed: true` 才會執行。修改已上架的行程會立刻出現在前台，MCP 的說明要求 AI 先跟使用者確認。客人諮詢（姓名、電話）刻意不開放給 MCP。內容規則寫在 `shared/mcp/tools.js`，任何 AI 連上都會讀到，另外也提供 `import_trip_from_pdf` prompt。

## 安裝

**給別人裝（或裝在另一台電腦）**：把這句貼給對方的 AI 工具（Claude Code、Codex、Cursor 等），AI 會自己下載、安裝、設定並檢查：

> 請照這份說明幫我安裝無穹旅行社的 MCP：https://raw.githubusercontent.com/JohnnyShihHg/TravelProject/master/mcp/INSTALL.md

步驟寫在 [INSTALL.md](INSTALL.md)，Claude Code 會另外裝上工作流程 skill（[skill/SKILL.md](skill/SKILL.md)）。

**在這個專案裡開發**：`cd mcp && npm install`，在專案根目錄開 Claude Code 就會讀到 `.mcp.json`。

裝好後可以用 `npm run check`（在 `mcp` 資料夾）確認套件與網站連線。

## 環境變數

| 變數 | 說明 |
|---|---|
| `TRAVEL_SITE_URL` | 網站網址，預設 `http://localhost:3000`；正式站是 `https://wuqiong-travel.nadia861130.workers.dev` |
| `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET` | 正式站補上 Cloudflare Access 後的 Service Token，本機開發不需要 |

⚠️ 正式站 `/admin` 目前還沒有任何驗證（見 `PLANNING_NOTES.md`），知道網址的人都能進後台，MCP 只是用同一組 API。補上 Cloudflare Access 後，裝了 MCP 的人要另外設定 Service Token（見上表）。

## 遠端版（網頁版、手機版 AI）

網址：`https://wuqiong-travel.nadia861130.workers.dev/mcp`（Streamable HTTP，無狀態）。

**加到 Claude（網頁版設定一次，手機 App 會自動同步）**：claude.ai →「設定」→「連接器」→「新增自訂連接器」，名稱填「無穹旅行社」，網址填上面那個，不用填 OAuth。之後在對話裡開啟這個連接器，說「建立 PDF-XXXXXX」即可。

遠端版沒有 `ingest_pdf`、`upload_image`（讀不到使用者電腦上的檔案），其他工具都一樣。

⚠️ `/mcp` 跟 `/admin` 一樣目前沒有驗證，知道網址的人都能用所有工具，包含改價格、上下架與刪除行程。**正式對外前一定要補上驗證。**

## 之後：補上驗證

買了自己的網域、設定 Cloudflare Access 時：

- `/admin`、`/api/admin`、`/mcp` 一起保護。
- 遠端版改用 OAuth 登入（claude.ai 的自訂連接器支援 OAuth），或在 Access 上設定讓連接器能通過。
- 本機版改用 Service Token（`CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET`），Access 上開放 `/api/admin/*`（`/api/admin/contacts*` 除外，MCP 用不到客人資料）與 `GET /media/*`。只需要匯入功能的話，可以只開放這些路徑：

- `GET /api/admin/destinations`、`/api/admin/spots`、`/api/admin/tags`
- `GET /api/admin/imports/*`、`POST /api/admin/imports`、`POST /api/admin/imports/*/media`、`PUT /api/admin/imports/*/content`、`POST /api/admin/imports/*/cleanup`
- `POST /api/admin/media`、`POST /api/admin/media/*/crop`、`GET /media/*`
- `POST /api/admin/trips/import`（匯入時新建的地點與景點也在這裡面做，不需要開放地點、景點的後台 API）
