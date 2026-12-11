-- 從 PDF 匯入行程（後台「匯入 PDF」頁 + MCP 的 import_trip）
--
-- 純新增資料表，不動任何既有資料表，沒有 cascade 風險。
-- trip_imports.trip_id 用 SET NULL：行程被刪掉時保留匯入紀錄，之後可以重新匯入。

CREATE TABLE trip_imports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  source_name TEXT NOT NULL,
  source_hash TEXT NOT NULL,
  trip_id INTEGER REFERENCES trips(id) ON DELETE SET NULL,
  created_by TEXT NOT NULL DEFAULT 'local',
  content TEXT,
  created_at TEXT NOT NULL DEFAULT (current_timestamp)
);

CREATE INDEX trip_imports_source_hash_idx ON trip_imports(source_hash);

CREATE TABLE trip_import_media (
  import_id INTEGER NOT NULL REFERENCES trip_imports(id) ON DELETE CASCADE,
  media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
  page INTEGER,
  sort_order INTEGER NOT NULL DEFAULT 0
);
