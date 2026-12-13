DROP TABLE entries;
--> statement-breakpoint
DROP TABLE entry_details;
--> statement-breakpoint
CREATE TABLE shops (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  memo TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'visited',
  owner_name TEXT,
  ai_level INTEGER,
  ai_reason TEXT,
  address TEXT,
  lat REAL,
  lng REAL,
  category TEXT,
  osm_ref TEXT,
  opening_hours TEXT,
  photo_blob_key TEXT,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE follow_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  folder_url TEXT NOT NULL,
  code TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE profile (
  id INTEGER PRIMARY KEY,
  display_name TEXT NOT NULL DEFAULT '',
  folder_url TEXT NOT NULL DEFAULT ''
);
