// Drizzle schema for the restaurant record space.
//
// shops: one row per recorded restaurant. owner_name NULL means the user's
// own record; a friend's name means it came in through an import attributed
// to that friend. ai_level/ai_reason are written only by the AI judging
// action. Coordinates come only from a real place resolution (Nominatim)
// or an import that carried them — never guessed.
//
// follow_sources: friends registered by follow code. The code itself is
// kept so the registration can be shown and removed; the Drive folder it
// points at is only read in a later phase.
//
// profile: a single row (id = 1) with the user's display name and their own
// Drive shared-folder URL, from which their follow code is derived.

import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const shops = sqliteTable("shops", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  memo: text("memo").notNull().default(""),
  status: text("status", { enum: ["visited", "want"] })
    .notNull()
    .default("visited"),
  ownerName: text("owner_name"),
  aiLevel: integer("ai_level"),
  aiReason: text("ai_reason"),
  address: text("address"),
  lat: real("lat"),
  lng: real("lng"),
  category: text("category"),
  osmRef: text("osm_ref"),
  openingHours: text("opening_hours"),
  photoBlobKey: text("photo_blob_key"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const followSources = sqliteTable("follow_sources", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  folderUrl: text("folder_url").notNull(),
  code: text("code").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const profile = sqliteTable("profile", {
  id: integer("id").primaryKey(),
  displayName: text("display_name").notNull().default(""),
  folderUrl: text("folder_url").notNull().default(""),
  // Written back by the user's Muse after it performs a Drive export on
  // request (message-board pattern); the space itself never touches Drive.
  lastExportAt: integer("last_export_at", { mode: "timestamp_ms" }),
});

// host_profile: a single row (id = 1) naming this space's host — the
// first user who registered in this space. Visitors (anyone whose device
// identity is not the host, or who has not registered) see a read-only
// visitor page with the host's recommended shops instead of the normal
// app. The host's userId is their Firestore identity id, and their shops
// are read from Firestore users/{userId}/shops like any followed friend.
export const hostProfile = sqliteTable("host_profile", {
  id: integer("id").primaryKey(),
  userId: text("user_id").notNull(),
  displayName: text("display_name").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// drive_requests: the message board between this space and the user's own
// Muse. The space only records a request (kind + status "pending"); the
// agent polls for pending rows, does the actual Drive work with its own
// connector access, and writes the outcome back via resolveDriveRequest.
export const driveRequests = sqliteTable("drive_requests", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  kind: text("kind", { enum: ["create_folder", "export"] }).notNull(),
  status: text("status", { enum: ["pending", "done", "error"] })
    .notNull()
    .default("pending"),
  note: text("note"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  processedAt: integer("processed_at", { mode: "timestamp_ms" }),
});
