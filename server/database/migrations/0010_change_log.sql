-- 修改紀錄與復原：每次後台或 AI（MCP）寫入時，記下資料列修改前後的差異。
--
-- 純新增資料表，不動任何既有資料表，沒有 cascade 風險。
-- 刻意不設外鍵：行程被刪掉之後，紀錄必須留著才能復原。

CREATE TABLE change_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  operation_id TEXT NOT NULL,
  source TEXT NOT NULL,
  action TEXT,
  summary TEXT NOT NULL,
  changes TEXT NOT NULL,
  undoable INTEGER NOT NULL DEFAULT 1,
  undo_of TEXT,
  undone_at TEXT,
  created_at TEXT NOT NULL DEFAULT (current_timestamp)
);

CREATE INDEX change_log_operation_idx ON change_log(operation_id);
