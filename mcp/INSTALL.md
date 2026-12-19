# 安裝無穹旅行社 MCP（給 AI 照著做）

> **給使用者：** 不用自己看這份。把下面這句貼給你的 AI 工具（Claude Code、Codex、Cursor 等能執行指令的 AI）就好：
>
> 「請照這份說明幫我安裝無穹旅行社的 MCP：https://raw.githubusercontent.com/JohnnyShihHg/TravelProject/master/mcp/INSTALL.md」
>
> 只用 claude.ai 網頁版或手機 App、不用安裝任何東西：改用遠端版，見 [README 的「遠端版」](README.md#遠端版網頁版手機版-ai)。

---

**給 AI：** 以下是安裝步驟。請依序執行，每一步確認成功再往下；遇到失敗先照「常見問題」處理，處理不了再告訴使用者卡在哪一步、錯誤訊息是什麼。不要跳過第 5 步的檢查。

裝好之後，使用者就能說「把 ~/Downloads/某某行程.pdf 建成行程」，AI 會在網站上建立行程**草稿**（檢查後到後台按發布，或請 AI 上架）。

## 固定值

| 項目 | 值 |
|---|---|
| 網站網址（`TRAVEL_SITE_URL`） | `https://wuqiong-travel.nadia861130.workers.dev` |
| 安裝位置（以下稱 `<DIR>`） | macOS／Linux：`~/wuqiong-travel`；Windows：`%USERPROFILE%\wuqiong-travel`。寫進設定檔時一律展開成**絕對路徑** |
| MCP 名稱 | `wuqiong-travel` |
| MCP 啟動方式 | `node <DIR>/mcp/server.mjs`，環境變數 `TRAVEL_SITE_URL` 設成上面的網址 |

## 1. 確認 Node.js

執行 `node -v`，需要 **22.13 以上**。

- 沒有 Node 或版本太舊：請使用者到 https://nodejs.org 下載安裝 LTS 版（或有 Homebrew 的話 `brew install node`），裝好後重新開終端機再繼續。
- 記下 `node` 的絕對路徑（macOS／Linux：`which node`；Windows：`where node`），第 4 步 Claude Desktop 會用到。

## 2. 下載程式

`<DIR>` 已經存在而且是 git 資料夾 → 在裡面執行 `git pull` 更新即可。

否則：

```bash
git clone --depth 1 https://github.com/JohnnyShihHg/TravelProject.git ~/wuqiong-travel
```

沒有 git 的話，改下載壓縮檔：

```bash
mkdir -p ~/wuqiong-travel && curl -L https://codeload.github.com/JohnnyShihHg/TravelProject/tar.gz/refs/heads/master | tar xz --strip-components=1 -C ~/wuqiong-travel
```

## 3. 安裝套件

```bash
cd ~/wuqiong-travel/mcp && npm install
```

只需要裝 `mcp` 資料夾，不用裝網站本身（根目錄）的套件。

## 4. 把 MCP 加進 AI 工具

先問使用者平常用哪個 AI 工具（可以多選）；如果使用者就是在你這個工具裡請你安裝，至少要裝在你自己身上。設定檔已經有其他 MCP 時要**合併**，不要覆蓋掉。

### Claude Code

```bash
claude mcp add wuqiong-travel -s user -e TRAVEL_SITE_URL=https://wuqiong-travel.nadia861130.workers.dev -- node <DIR>/mcp/server.mjs
```

再安裝工作流程 skill（讓 Claude 知道怎麼用這個 MCP）：

```bash
mkdir -p ~/.claude/skills/wuqiong-trip-import && cp <DIR>/mcp/skill/SKILL.md ~/.claude/skills/wuqiong-trip-import/SKILL.md
```

### Claude Desktop

設定檔位置：macOS `~/Library/Application Support/Claude/claude_desktop_config.json`；Windows `%APPDATA%\Claude\claude_desktop_config.json`。在 `mcpServers` 裡加入（`command` 用第 1 步記下的 node **絕對路徑**，因為 Claude Desktop 讀不到終端機的 PATH）：

```json
{
  "mcpServers": {
    "wuqiong-travel": {
      "command": "/node 的絕對路徑",
      "args": ["<DIR>/mcp/server.mjs"],
      "env": { "TRAVEL_SITE_URL": "https://wuqiong-travel.nadia861130.workers.dev" }
    }
  }
}
```

改完請使用者完全結束 Claude Desktop（macOS 用 ⌘Q）再打開。

### Codex

```bash
codex mcp add wuqiong-travel --env TRAVEL_SITE_URL=https://wuqiong-travel.nadia861130.workers.dev -- node <DIR>/mcp/server.mjs
```

### Cursor

在 `~/.cursor/mcp.json` 的 `mcpServers` 加入跟 Claude Desktop 一樣的設定。

### 其他支援 MCP 的工具

用 stdio 方式加入：指令 `node`、參數 `<DIR>/mcp/server.mjs`、環境變數 `TRAVEL_SITE_URL`。

## 5. 檢查

```bash
cd <DIR>/mcp && TRAVEL_SITE_URL=https://wuqiong-travel.nadia861130.workers.dev npm run check
```

（Windows PowerShell：先 `$env:TRAVEL_SITE_URL="https://wuqiong-travel.nadia861130.workers.dev"` 再 `npm run check`。）

三項都是 ✅ 才算完成。

## 6. 告訴使用者

- 安裝完成，裝在哪個 AI 工具。
- **要重開 AI 工具**（或開新對話）MCP 才會出現。
- 之後的用法：「把 PDF 檔路徑 建成行程」，或在後台「匯入 PDF」拿到代碼後說「建立 PDF-XXXXXX」。
- 建出來的行程是草稿，要先到網站後台檢查，再自己按發布或請 AI 上架；新建的地點和景點會直接公開。

## 更新

```bash
cd <DIR> && git pull && cd mcp && npm install
```

Claude Code 使用者另外重新複製一次 skill（第 4 步的 `cp` 指令）。

## 解除安裝

- Claude Code：`claude mcp remove wuqiong-travel -s user`，並刪除 `~/.claude/skills/wuqiong-trip-import`
- Codex：`codex mcp remove wuqiong-travel`
- Claude Desktop／Cursor：從設定檔的 `mcpServers` 刪掉 `wuqiong-travel`
- 最後刪除 `<DIR>` 資料夾

## 常見問題

| 狀況 | 處理 |
|---|---|
| `npm install` 時 `@napi-rs/canvas` 下載失敗 | 網路問題居多，重試一次；公司網路有擋的話換網路 |
| 檢查時「網站要求登入」 | 網站加了 Cloudflare Access，向網站管理者索取 Service Token，設成環境變數 `CF_ACCESS_CLIENT_ID`、`CF_ACCESS_CLIENT_SECRET`（MCP 設定與檢查指令都要加）。不要把 token 貼到對話或存進 git |
| Claude Desktop 看不到工具 | `command` 沒用 node 的絕對路徑，或沒有完全結束再重開 |
| 重開後還是看不到工具 | Claude Code 執行 `claude mcp list` 看狀態；其他工具看它的 MCP 記錄檔 |
