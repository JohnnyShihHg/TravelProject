# 無穹旅行社 MCP

讓 AI（Claude Desktop、Claude Code、Cursor 等支援 MCP 的工具）把行程 PDF 建成網站上的行程**草稿**。

## 使用流程

PDF 會被拆成「依閱讀順序排好的文字段落＋圖片」（頁首頁尾自動濾掉），圖片上傳到網站圖片庫（正式站是 R2），AI 照這個順序寫每日行程，圖文位置就跟 PDF 一致。拆解邏輯在 `shared/pdf/layout.js`，兩條路線共用，結果完全一樣。

**本機 AI（Claude Code、Claude Desktop、Cursor）**：直接給 AI PDF 的檔案路徑，例如「把 ~/Downloads/峴港五日.pdf 建成行程」。MCP 的 `ingest_pdf` 會在你的電腦上拆解並上傳，不用開後台。

**網頁版 AI（之後 MCP 搬到 Cloudflare 時）**：網頁版的 AI 沒辦法把 PDF 檔交給遠端 MCP，所以要先到後台「匯入 PDF」（`/admin/imports`）上傳，拿到匯入代碼（例如 `PDF-4QSV27`），再跟 AI 說「建立 PDF-4QSV27」。後台也可以勾掉不要的圖（例如名片）。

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
| `upload_image` | 上傳單張本機圖片 |
| `import_trip` | 一次建立行程（可同時新建地點、景點），先 `dryRun: true` 檢查再正式送出 |
| `cleanup_import` | 行程建好後，刪掉這次匯入上傳、但網站上沒有任何地方用到的圖片（例如純圖片 PDF 的整頁投影片） |

刻意沒有發布、修改既有行程的工具；唯一的刪除是 `cleanup_import`，只刪這次匯入上傳、而且沒在使用中的圖片，行程還沒建立時會拒絕執行。內容規則（業務聯絡資訊不放進內文、圖文照 PDF 順序、景點怎麼判斷）寫在 `server.mjs` 的 `INSTRUCTIONS`，任何 AI 連上都會讀到，另外也提供 `import_trip_from_pdf` prompt。

## 安裝

```bash
cd mcp && npm install
```

**Claude Code**：在專案根目錄開啟就會讀到 `.mcp.json`，不用另外設定。

**Claude Desktop／Cursor**：在 MCP 設定檔加入：

```json
{
  "mcpServers": {
    "wuqiong-travel": {
      "command": "node",
      "args": ["/絕對路徑/TravelProject/mcp/server.mjs"],
      "env": {
        "TRAVEL_SITE_URL": "http://localhost:3000"
      }
    }
  }
}
```

## 環境變數

| 變數 | 說明 |
|---|---|
| `TRAVEL_SITE_URL` | 網站網址，預設 `http://localhost:3000` |
| `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET` | 正式站補上 Cloudflare Access 後的 Service Token，本機開發不需要 |

⚠️ 正式站 `/admin` 目前還沒有任何驗證（見 `PLANNING_NOTES.md`）。在補上 Cloudflare Access 之前，**不要**把 `TRAVEL_SITE_URL` 指向正式站給別人用。

## 之後：改成 Cloudflare 上的遠端 MCP

除了 `ingest_pdf`（它要讀使用者電腦上的檔案，只能在本機跑），工具定義可以原封不動搬過去，只換 transport（stdio → Streamable HTTP），驗證改用 Cloudflare Access 的 OAuth，網頁版 AI（claude.ai、ChatGPT）也能連。Service Token 在 Access 上只開放這些路徑：

- `GET /api/admin/destinations`、`/api/admin/spots`、`/api/admin/tags`
- `GET /api/admin/imports/*`、`POST /api/admin/imports`、`POST /api/admin/imports/*/media`、`PUT /api/admin/imports/*/content`、`POST /api/admin/imports/*/cleanup`
- `POST /api/admin/media`
- 匯入時會新建地點與景點，但這是在 `POST /api/admin/trips/import` 裡做的，不需要開放地點、景點的後台 API
- `POST /api/admin/trips/import`
