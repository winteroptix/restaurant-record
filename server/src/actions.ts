// Actions for the restaurant record space.
//
// Data rules:
// - Shops are user-owned records. Nothing here seeds or invents rows.
// - AI features (recommendation judging, natural-language search, X draft)
//   run through ctx.inference with zod schemas.
// - Place resolution and nearby search use key-less OpenStreetMap services
//   (Nominatim / Overpass) fetched directly from the action, so a rebuilt
//   copy of this space works in anyone's environment without an API key.
// - Follow codes are base64url(JSON {v, name, folderUrl}); the encoding is
//   only obfuscation — the real access control is the Drive folder's
//   view-only link sharing, as agreed with the user.
// - Drive work goes through a message board: the space only records
//   requests (drive_requests); the user's own Muse performs the Drive
//   operations with its connector access and writes results back via
//   resolveDriveRequest. The space never accesses Drive directly.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { asc, desc, eq } from "drizzle-orm";
import * as schema from "./schema";

type ShopRow = typeof schema.shops.$inferSelect;

const shopOut = z.object({
  id: z.number(),
  name: z.string(),
  memo: z.string(),
  status: z.enum(["visited", "want"]),
  ownerName: z.string().nullable(),
  aiLevel: z.number().nullable(),
  aiReason: z.string().nullable(),
  address: z.string().nullable(),
  lat: z.number().nullable(),
  lng: z.number().nullable(),
  category: z.string().nullable(),
  openingHours: z.string().nullable(),
  photoUrl: z.string().nullable(),
  createdAt: z.string(),
});

type ShopOut = z.infer<typeof shopOut>;

async function toShopOut(ctx: Ctx, row: ShopRow): Promise<ShopOut> {
  return {
    id: row.id,
    name: row.name,
    memo: row.memo,
    status: row.status,
    ownerName: row.ownerName,
    aiLevel: row.aiLevel,
    aiReason: row.aiReason,
    address: row.address,
    lat: row.lat,
    lng: row.lng,
    category: row.category,
    openingHours: row.openingHours,
    photoUrl: row.photoBlobKey ? await ctx.blobs.getUrl(row.photoBlobKey) : null,
    createdAt: row.createdAt.toISOString(),
  };
}

const okResponse = z.object({ ok: z.literal(true) });

// ---------- follow code helpers ----------

interface FollowCodePayload {
  v: 1;
  name: string;
  folderUrl: string;
}

function encodeFollowCode(payload: FollowCodePayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodeFollowCode(code: string): FollowCodePayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(code.trim(), "base64url").toString("utf8"));
  } catch {
    throw new Error("フォローコードを読み取れませんでした。コード全体がコピーできているか確認してください。");
  }
  const p = parsed as Partial<FollowCodePayload> | null;
  if (!p || typeof p !== "object" || typeof p.name !== "string" || !p.name.trim() || typeof p.folderUrl !== "string" || !/^https:\/\//.test(p.folderUrl)) {
    throw new Error("フォローコードの形式が正しくありません。");
  }
  return { v: 1, name: p.name.trim(), folderUrl: p.folderUrl };
}

async function myFollowCode(ctx: Ctx): Promise<string | null> {
  const db = ctx.db<typeof schema>();
  const [prof] = await db.select().from(schema.profile).where(eq(schema.profile.id, 1));
  if (!prof || !prof.displayName.trim() || !prof.folderUrl.trim()) return null;
  return encodeFollowCode({ v: 1, name: prof.displayName.trim(), folderUrl: prof.folderUrl.trim() });
}

// ---------- opening-hours evaluation (Asia/Tokyo) ----------

const DAY_INDEX: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const DAY_TOKEN: Record<string, number> = { Su: 0, Mo: 1, Tu: 2, We: 3, Th: 4, Fr: 5, Sa: 6 };

function tokyoNow(): { day: number; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Tokyo",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  let day = 0;
  let hour = 0;
  let minute = 0;
  for (const part of parts) {
    if (part.type === "weekday") day = DAY_INDEX[part.value] ?? 0;
    if (part.type === "hour") hour = Number(part.value);
    if (part.type === "minute") minute = Number(part.value);
  }
  return { day, minutes: hour * 60 + minute };
}

function parseTimeToken(token: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(token.trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * Best-effort evaluation of an OSM opening_hours string at the current
 * Tokyo time. Returns "open" / "closed" / "unknown" plus the closing time
 * (as written, e.g. "26:00") when the place is open and it is known.
 * Anything outside the supported grammar is "unknown" — never guessed.
 */
function evaluateOpeningHours(raw: string | null): { state: "open" | "closed" | "unknown"; closeTime: string | null } {
  if (!raw) return { state: "unknown", closeTime: null };
  const text = raw.trim();
  if (text === "24/7") return { state: "open", closeTime: null };
  const now = tokyoNow();
  let sawRule = false;
  let anyOpen = false;
  let closeTime: string | null = null;

  const dayMatches = (daySpec: string | undefined, day: number): boolean => {
    if (!daySpec) return true;
    for (const part of daySpec.split(",")) {
      const range = part.trim().split("-").map((t) => DAY_TOKEN[t.trim()]);
      if (range.length === 1 && range[0] !== undefined && range[0] === day) return true;
      if (range.length === 2 && range[0] !== undefined && range[1] !== undefined) {
        let d = range[0];
        for (let i = 0; i < 7; i++) {
          if (d === day) return true;
          if (d === range[1]) break;
          d = (d + 1) % 7;
        }
      }
    }
    return false;
  };

  for (const ruleRaw of text.split(";")) {
    const rule = ruleRaw.trim();
    if (!rule) continue;
    const m = /^((?:Mo|Tu|We|Th|Fr|Sa|Su)(?:\s*-\s*(?:Mo|Tu|We|Th|Fr|Sa|Su))?(?:\s*,\s*(?:Mo|Tu|We|Th|Fr|Sa|Su)(?:\s*-\s*(?:Mo|Tu|We|Th|Fr|Sa|Su))?)*)?\s*(.*)$/.exec(rule);
    if (!m) return { state: "unknown", closeTime: null };
    const daySpec = m[1]?.trim() || undefined;
    const rest = (m[2] ?? "").trim();
    if (rest === "off") {
      if (dayMatches(daySpec, now.day)) sawRule = true;
      continue;
    }
    if (rest === "24/7") {
      if (dayMatches(daySpec, now.day)) return { state: "open", closeTime: null };
      sawRule = true;
      continue;
    }
    const ranges = rest.split(",").map((r) => r.trim()).filter(Boolean);
    if (ranges.length === 0) return { state: "unknown", closeTime: null };
    let ruleValid = true;
    for (const range of ranges) {
      const bounds = range.split("-").map((t) => t.trim());
      if (bounds.length !== 2) { ruleValid = false; break; }
      const start = parseTimeToken(bounds[0] ?? "");
      const end = parseTimeToken(bounds[1] ?? "");
      if (start === null || end === null) { ruleValid = false; break; }
      // Same-day rule covering now.
      if (dayMatches(daySpec, now.day)) {
        sawRule = true;
        if (end > start && now.minutes >= start && now.minutes < end) { anyOpen = true; closeTime = bounds[1] ?? null; }
        if (end <= start && now.minutes >= start) { anyOpen = true; closeTime = bounds[1] ?? null; }
      }
      // Overnight range started yesterday, still running this morning.
      if (end <= start && dayMatches(daySpec, (now.day + 6) % 7) && now.minutes < end) {
        sawRule = true;
        anyOpen = true;
        closeTime = bounds[1] ?? null;
      }
    }
    if (!ruleValid) return { state: "unknown", closeTime: null };
  }
  if (anyOpen) return { state: "open", closeTime };
  if (sawRule) return { state: "closed", closeTime: null };
  return { state: "unknown", closeTime: null };
}

// ---------- Nominatim / Overpass ----------

const NOMINATIM_UA = "MuseRestaurantRecord/1.0 (personal restaurant log)";

// ---------- food-only filtering for name search ----------
// Shop-name search must only surface places you could actually eat or
// buy food at. Nominatim returns every named feature that matches the
// text — schools (amenity=school), roads (highway=tertiary), stations,
// offices — so candidates are filtered by their OSM class/type here,
// and Overpass name searches use the same allowlists in the query
// itself plus a tag check on the returned elements.
//
// amenity: eating / drinking places.
const FOOD_AMENITY_TYPES = new Set([
  "restaurant", "cafe", "bar", "pub", "izakaya", "fast_food",
  "food_court", "biergarten", "ice_cream", "juice_bar", "bbq",
]);
// shop: food shops (bakery, sweets, coffee/tea, deli and close kin).
const FOOD_SHOP_TYPES = new Set([
  "bakery", "confectionery", "pastry", "coffee", "tea", "deli",
  "ice_cream", "chocolate", "cheese", "seafood", "butcher",
  "greengrocer", "health_food", "wine", "alcohol", "beverages",
]);

const FOOD_AMENITY_RE = `^(${[...FOOD_AMENITY_TYPES].join("|")})$`;
const FOOD_SHOP_RE = `^(${[...FOOD_SHOP_TYPES].join("|")})$`;

/** Nominatim jsonv2: `category` is the OSM class, `type` the subtype. */
function isFoodNominatim(cls: string | undefined, type: string | undefined): boolean {
  if (!cls || !type) return false;
  if (cls === "amenity") return FOOD_AMENITY_TYPES.has(type);
  if (cls === "shop") return FOOD_SHOP_TYPES.has(type);
  return false;
}

/** Overpass element tags: passes only for a food amenity or food shop. */
function isFoodOverpassTags(tags: Record<string, string>): boolean {
  if (tags.amenity) return FOOD_AMENITY_TYPES.has(tags.amenity);
  if (tags.shop) return FOOD_SHOP_TYPES.has(tags.shop);
  return false;
}

interface PlaceCandidate {
  osmRef: string;
  name: string;
  address: string | null;
  lat: number;
  lng: number;
  category: string | null;
  // Distance from the searcher's current location when it was provided;
  // candidates are sorted by it. Null when no location was available.
  distanceM: number | null;
}

function buildAddress(addr: Record<string, string> | undefined, displayName: string): string | null {
  if (addr) {
    const parts = [
      addr.postcode ? `〒${addr.postcode}` : "",
      addr.province ?? addr.state ?? "",
      addr.city ?? addr.town ?? addr.village ?? "",
      addr.suburb ?? "",
      addr.quarter ?? "",
      addr.neighbourhood ?? "",
      addr.road ?? "",
      addr.house_number ?? "",
    ].filter(Boolean);
    const joined = parts.join(" ").replace(/ +/g, " ").trim();
    if (joined) return joined;
  }
  const fallback = displayName.replace(/,\s*日本$/, "").trim();
  return fallback || null;
}

/**
 * Nominatim GET with short retries: a dropped socket (ECONNRESET) or a
 * 5xx response is retried up to 3 attempts with a brief pause, so one
 * transient failure does not fail the whole lookup. Other HTTP errors
 * throw immediately.
 */
async function nominatimJson<T>(url: URL): Promise<T> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url.toString(), {
        headers: { "User-Agent": NOMINATIM_UA, "Accept-Language": "ja", Accept: "application/json" },
        signal: AbortSignal.timeout(12000),
      });
      if (res.status === 429 || res.status >= 500) {
        lastError = new Error(`status ${res.status}`);
      } else if (!res.ok) {
        throw new Error(`場所の検索に失敗しました（${res.status}）。時間をおいてもう一度お試しください。`);
      } else {
        return (await res.json()) as T;
      }
    } catch (e) {
      if (e instanceof Error && e.message.startsWith("場所の検索に失敗しました")) throw e;
      lastError = e;
    }
    if (attempt < 2) await sleepMs(800 * (attempt + 1));
  }
  throw new Error(`場所の検索に失敗しました${lastError instanceof Error ? `（${lastError.message}）` : ""}。時間をおいてもう一度お試しください。`);
}

async function nominatimSearch(query: string, near: { lat: number; lng: number } | null): Promise<PlaceCandidate[]> {
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("q", query);
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("addressdetails", "1");
  // Fetch wide and deep (Nominatim's maximum is 50): its own ranking is
  // by importance, so a small limit cuts the nearest shop before the
  // distance sort below ever sees it. We fetch the full 50, compute
  // distances for all of them, sort nearest-first, and only then cut
  // down to the display count.
  url.searchParams.set("limit", "50");
  url.searchParams.set("countrycodes", "jp");
  url.searchParams.set("dedupe", "1");
  if (near) {
    // Bias the search toward the searcher's surroundings (~100km box).
    // bounded stays 0: the viewbox is only a proximity hint for
    // Nominatim's ranking and must never cut candidates off — the
    // distance sort below makes the final order deterministic.
    const viewbox = [near.lng - 1.1, near.lat + 0.9, near.lng + 1.1, near.lat - 0.9].join(",");
    url.searchParams.set("viewbox", viewbox);
    url.searchParams.set("bounded", "0");
  }
  const data = await nominatimJson<Array<{
    osm_type: string;
    osm_id: number;
    name?: string;
    display_name: string;
    lat: string;
    lon: string;
    category?: string;
    class?: string;
    type?: string;
    address?: Record<string, string>;
  }>>(url);
  const seen = new Set<string>();
  const candidates = data
    // Food-only: drop schools, roads, stations and every other
    // non-food feature Nominatim matched by name alone.
    .filter((d) => d.name && isFoodNominatim(d.category ?? d.class, d.type))
    .map((d) => {
      const lat = Number(d.lat);
      const lng = Number(d.lon);
      return {
        osmRef: `${d.osm_type}/${d.osm_id}`,
        name: d.name ?? "",
        address: buildAddress(d.address, d.display_name),
        lat,
        lng,
        category: d.type ?? d.category ?? null,
        distanceM: near ? haversineM(near.lat, near.lng, lat, lng) : null,
      };
    })
    .filter((c) => {
      if (seen.has(c.osmRef)) return false;
      seen.add(c.osmRef);
      return true;
    });
  if (near) {
    candidates.sort((a, b) => (a.distanceM ?? 0) - (b.distanceM ?? 0));
    return candidates.slice(0, 20);
  }
  return candidates.slice(0, 10);
}

function mergeCandidates(base: PlaceCandidate[], extra: PlaceCandidate[], near: { lat: number; lng: number } | null): PlaceCandidate[] {
  const byRef = new Map<string, PlaceCandidate>();
  for (const c of [...base, ...extra]) if (!byRef.has(c.osmRef)) byRef.set(c.osmRef, c);
  const merged = [...byRef.values()];
  if (near) {
    for (const c of merged) if (c.distanceM === null) c.distanceM = haversineM(near.lat, near.lng, c.lat, c.lng);
    merged.sort((a, b) => (a.distanceM ?? 0) - (b.distanceM ?? 0));
    return merged.slice(0, 20);
  }
  return merged.slice(0, 10);
}

function escapeNameForOverpass(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\"]/g, "");
}

/**
 * Direct Overpass name search around the searcher's current location.
 * Nominatim's free-text ranking can miss a nearby OSM node entirely
 * (chain branches especially), so when a location is available we also
 * ask Overpass for every amenity whose name starts with the query
 * within 10km, and merge the results before distance sorting.
 * Best-effort: callers treat a failure as "no extra candidates".
 */
async function overpassNearName(name: string, near: { lat: number; lng: number }): Promise<PlaceCandidate[]> {
  const escaped = escapeNameForOverpass(name);
  if (!escaped) return [];
  const query = `[out:json][timeout:15];(node["name"~"^${escaped}"]["amenity"~"${FOOD_AMENITY_RE}"](around:10000,${near.lat},${near.lng});way["name"~"^${escaped}"]["amenity"~"${FOOD_AMENITY_RE}"](around:10000,${near.lat},${near.lng});node["name"~"^${escaped}"]["shop"~"${FOOD_SHOP_RE}"](around:10000,${near.lat},${near.lng});way["name"~"^${escaped}"]["shop"~"${FOOD_SHOP_RE}"](around:10000,${near.lat},${near.lng}););out center tags 50;`;
  const data = await overpassQuery(query);
  const candidates: PlaceCandidate[] = [];
  for (const el of data.elements) {
    const tags = el.tags ?? {};
    const elLat = el.lat ?? el.center?.lat;
    const elLng = el.lon ?? el.center?.lon;
    if (elLat === undefined || elLng === undefined || !tags.name) continue;
    if (!isFoodOverpassTags(tags)) continue;
    candidates.push({
      osmRef: `${el.type}/${el.id}`,
      name: tags.branch ? `${tags.name}（${tags.branch}）` : tags.name,
      address: addressFromTags(tags),
      lat: elLat,
      lng: elLng,
      category: tags.cuisine ?? tags.amenity ?? tags.shop ?? null,
      distanceM: haversineM(near.lat, near.lng, elLat, elLng),
    });
  }
  candidates.sort((a, b) => (a.distanceM ?? 0) - (b.distanceM ?? 0));
  return candidates;
}

const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  "https://overpass.osm.jp/api/interpreter",
  "https://overpass.nchc.org.tw/api/interpreter",
];

const CATEGORY_FILTERS: Record<string, string> = {
  all: `"amenity"~"^(restaurant|cafe|fast_food|bar|pub|izakaya|food_court)$"`,
  restaurant: `"amenity"="restaurant"`,
  ramen: `"cuisine"~"ramen"`,
  cafe: `"amenity"~"^(cafe|fast_food)$"`,
  izakaya: `"amenity"~"^(izakaya|bar|pub)$"`,
};

function haversineM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}

interface NearbyPlace {
  osmRef: string;
  name: string;
  lat: number;
  lng: number;
  distanceM: number;
  category: string | null;
  cuisine: string | null;
  address: string | null;
  openingHours: string | null;
  openState: "open" | "closed" | "unknown";
  closeTime: string | null;
}

interface OverpassElement {
  type: string;
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

const sleepMs = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function overpassQuery(query: string): Promise<{ elements: OverpassElement[] }> {
  let lastError: unknown = null;
  // Hard overall budget (kept just under the client's 45-second
  // watchdog). Two passes over the endpoint list: connection resets
  // (ECONNRESET), dropped sockets and "at capacity" 502s from the
  // public Overpass instances are usually transient, and the instances
  // themselves advise retrying with backoff — so a failed first pass is
  // retried once after a pause before giving up.
  const deadline = Date.now() + 40000;
  for (let pass = 0; pass < 2; pass++) {
    if (pass > 0) {
      const remaining = deadline - Date.now();
      if (remaining <= 3000) break;
      await sleepMs(Math.min(2000, remaining - 2000));
    }
    for (const endpoint of OVERPASS_ENDPOINTS) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "User-Agent": NOMINATIM_UA, Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
          body: `data=${encodeURIComponent(query)}`,
          signal: AbortSignal.timeout(Math.min(10000, remaining)),
        });
        if (res.status === 429 || res.status >= 500) {
          lastError = new Error(`status ${res.status}`);
          continue;
        }
        if (!res.ok) {
          lastError = new Error(`status ${res.status}`);
          continue;
        }
        const parsed = (await res.json()) as { elements?: OverpassElement[]; remark?: string; error?: string };
        if (parsed.elements) return { elements: parsed.elements };
        // HTTP 200 without elements is an error in disguise: some
        // instances answer 200 with an XML error page (which fails
        // json() above), a JSON remark, or a JSON error field.
        lastError = new Error(parsed.remark ?? parsed.error ?? "invalid response");
      } catch (e) {
        lastError = e;
      }
    }
  }
  throw new Error(`OpenStreetMap への問い合わせに失敗しました${lastError instanceof Error ? `（${lastError.message}）` : ""}。時間をおいてもう一度お試しください。`);
}

function addressFromTags(tags: Record<string, string>): string | null {
  const parts = [
    tags["addr:province"] ?? "",
    tags["addr:city"] ?? "",
    tags["addr:suburb"] ?? "",
    tags["addr:quarter"] ?? "",
    tags["addr:neighbourhood"] ?? "",
    tags["addr:street"] ?? "",
    tags["addr:housenumber"] ?? "",
  ].filter(Boolean);
  return parts.length ? parts.join("") : null;
}

/**
 * Fallback place resolution: geocode the area hint with Nominatim, then
 * search Overpass for POIs whose name matches around that point. Chain
 * brands often fail Nominatim's free-text name+area search, so this path
 * matters. Name matching is exact or "name + branch" (e.g. サイゼリヤ
 * with a branch tag) only — no fuzzy guessing.
 */
async function overpassByName(name: string, area: string, near: { lat: number; lng: number } | null): Promise<PlaceCandidate[]> {
  if (!area) return [];
  // Same tolerant resolution as the pickup flow: 「〜周辺」-style area
  // hints resolve via the suffix-stripped / station variants too.
  const center = await geocodeArea(area);
  if (!center) return [];
  const centerLat = center.lat;
  const centerLng = center.lng;
  const escaped = escapeNameForOverpass(name);
  const query = `[out:json][timeout:15];(node["name"~"^${escaped}"]["amenity"~"${FOOD_AMENITY_RE}"](around:10000,${centerLat},${centerLng});way["name"~"^${escaped}"]["amenity"~"${FOOD_AMENITY_RE}"](around:10000,${centerLat},${centerLng});node["name"~"^${escaped}"]["shop"~"${FOOD_SHOP_RE}"](around:10000,${centerLat},${centerLng});way["name"~"^${escaped}"]["shop"~"${FOOD_SHOP_RE}"](around:10000,${centerLat},${centerLng}););out center tags 50;`;
  const data = await overpassQuery(query);
  const candidates: PlaceCandidate[] = [];
  for (const el of data.elements) {
    const tags = el.tags ?? {};
    const elLat = el.lat ?? el.center?.lat;
    const elLng = el.lon ?? el.center?.lon;
    if (elLat === undefined || elLng === undefined || !tags.name) continue;
    if (!isFoodOverpassTags(tags)) continue;
    candidates.push({
      osmRef: `${el.type}/${el.id}`,
      name: tags.branch ? `${tags.name}（${tags.branch}）` : tags.name,
      address: addressFromTags(tags),
      lat: elLat,
      lng: elLng,
      category: tags.cuisine ?? tags.amenity ?? tags.shop ?? null,
      distanceM: near ? haversineM(near.lat, near.lng, elLat, elLng) : null,
    });
  }
  const origin = near ?? { lat: centerLat, lng: centerLng };
  candidates.sort((a, b) => haversineM(origin.lat, origin.lng, a.lat, a.lng) - haversineM(origin.lat, origin.lng, b.lat, b.lng));
  return candidates.slice(0, near ? 20 : 10);
}

async function overpassNearby(lat: number, lng: number, radiusM: number, category: string): Promise<NearbyPlace[]> {
  const filter = CATEGORY_FILTERS[category] ?? CATEGORY_FILTERS.all;
  // Fetch generously (Overpass returns in id order, not distance
  // order): a small out-limit would cut shops before the distance
  // sort below runs. Sorting happens over the full fetched set.
  const query = `[out:json][timeout:15];(node[${filter}](around:${radiusM},${lat},${lng});way[${filter}](around:${radiusM},${lat},${lng}););out center tags 200;`;
  const data = await overpassQuery(query);
  const places: NearbyPlace[] = [];
  for (const el of data.elements) {
    const tags = el.tags ?? {};
    const name = tags.name;
    if (!name) continue;
    const pLat = el.lat ?? el.center?.lat;
    const pLng = el.lon ?? el.center?.lon;
    if (pLat === undefined || pLng === undefined) continue;
    const openingHours = tags.opening_hours ?? null;
    const ev = evaluateOpeningHours(openingHours);
    places.push({
      osmRef: `${el.type}/${el.id}`,
      name,
      lat: pLat,
      lng: pLng,
      distanceM: haversineM(lat, lng, pLat, pLng),
      category: tags.amenity ?? null,
      cuisine: tags.cuisine ?? null,
      address: addressFromTags(tags),
      openingHours,
      openState: ev.state,
      closeTime: ev.closeTime,
    });
  }
  places.sort((a, b) => a.distanceM - b.distanceM);
  return places;
}

/**
 * Query variants for a free-text area name. People naturally type
 * things like 「新宿駅周辺」, but Nominatim has no place literally
 * named that and returns zero results (verified live: 「新宿駅周辺」
 * → none, 「新宿駅」 → the station). So try, in order: the raw text,
 * the text with generic "around here" suffixes (周辺・付近・近辺・
 * あたり・界隈・エリア…) stripped repeatedly, and the station form
 * (〜駅) of the stripped text, since many area names are station
 * names typed without 駅.
 */
function areaQueryVariants(area: string): string[] {
  const variants: string[] = [];
  const push = (s: string) => {
    const t = s.trim();
    if (t && !variants.includes(t)) variants.push(t);
  };
  const raw = area.trim();
  push(raw);
  const SUFFIXES = ["周辺部", "周辺", "付近", "近辺", "あたり", "辺り", "界隈", "エリア", "近く"];
  let stripped = raw;
  for (;;) {
    const hit = SUFFIXES.find((s) => stripped.length > s.length && stripped.endsWith(s));
    if (!hit) break;
    stripped = stripped.slice(0, stripped.length - hit.length).trim();
  }
  push(stripped);
  if (stripped && !stripped.endsWith("駅")) push(`${stripped}駅`);
  return variants;
}

async function geocodeArea(area: string): Promise<{ lat: number; lng: number } | null> {
  for (const q of areaQueryVariants(area)) {
    const url = new URL("https://nominatim.openstreetmap.org/search");
    url.searchParams.set("q", q);
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("limit", "1");
    url.searchParams.set("countrycodes", "jp");
    let data: Array<{ lat: string; lon: string }>;
    try {
      data = await nominatimJson<Array<{ lat: string; lon: string }>>(url);
    } catch {
      continue;
    }
    const first = data[0];
    if (first) return { lat: Number(first.lat), lng: Number(first.lon) };
  }
  return null;
}

// ---------- record API proxy (the only data path for the client) ----------
//
// All of the client's data access goes through these actions: the
// space server performs every record API call (attaching the shared
// API key server-side) and returns the documents. The client never
// talks to the record API directly and never holds the API key; the
// key below exists only on the server.

const RECORD_API_BASE = "https://restaurant-record-api.kazoo1080.workers.dev/v1";
const RECORD_API_KEY = "__SHARED_API_KEY__";

type FsPlain = string | number | boolean | null | FsPlain[] | { [k: string]: FsPlain };

const fsPlainSchema: z.ZodType<FsPlain> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(fsPlainSchema),
    z.record(z.string(), fsPlainSchema),
  ]),
);
const fsDataSchema = z.record(z.string(), fsPlainSchema);
type FsData = Record<string, FsPlain>;

const FS_PATH_RE = /^(users|profiles|picks|ai_requests)(\/[A-Za-z0-9_-]+)*$/;

function assertFsPath(path: string): string {
  const clean = path.replace(/^\/+|\/+$/g, "");
  if (!FS_PATH_RE.test(clean)) throw new Error("パスが正しくありません。");
  return clean;
}

async function fsServerFetch(path: string, init?: RequestInit): Promise<Response> {
  // Network-level failures (e.g. ECONNRESET when a reused keep-alive
  // connection turns out to be dead, which hits POSTs right after a GET)
  // are retried up to 3 attempts total with ~300ms between attempts.
  // HTTP error statuses are responses, not failures: return them as-is.
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fetch(`${RECORD_API_BASE}/${path}`, {
        ...init,
        headers: { "Content-Type": "application/json", "X-Api-Key": RECORD_API_KEY, ...(init?.headers ?? {}) },
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      if (attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
    }
  }
  throw new Error("サーバーからデータに接続できませんでした。時間をおいてもう一度お試しください。");
}

async function fsServerErrorMessage(res: Response, what: string): Promise<string> {
  let detail = "";
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body.error === "string") detail = body.error;
    else if (body.error && typeof body.error === "object" && "message" in body.error) {
      detail = String((body.error as { message?: unknown }).message ?? "");
    }
  } catch { /* ignore */ }
  if (res.status === 403 || res.status === 401) {
    return `${what}が権限で拒否されました。時間をおいてもう一度お試しください。${detail ? `（${detail}）` : ""}`;
  }
  return `${what}に失敗しました（${res.status}）${detail ? `: ${detail}` : ""}。時間をおいてもう一度お試しください。`;
}

// ---------- actions ----------

const followOut = z.object({
  id: z.number(),
  name: z.string(),
  folderUrl: z.string(),
  createdAt: z.string(),
});

const driveRequestOut = z.object({
  id: z.number(),
  kind: z.enum(["create_folder", "export"]),
  status: z.enum(["pending", "done", "error"]),
  note: z.string().nullable(),
  createdAt: z.string(),
  processedAt: z.string().nullable(),
});

export const Actions = {
  getState: defineAction({
    description: "登録済みの店・フォロー相手・自分のプロフィールとフォローコードをまとめて返します。",
    request: z.object({}),
    response: z.object({
      shops: z.array(shopOut),
      follows: z.array(followOut),
      profile: z.object({
        displayName: z.string(),
        folderUrl: z.string(),
        myCode: z.string().nullable(),
        lastExportAt: z.string().nullable(),
      }),
      driveRequests: z.array(driveRequestOut),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.shops).orderBy(desc(schema.shops.createdAt), desc(schema.shops.id));
      const shops = await Promise.all(rows.map((r) => toShopOut(ctx, r)));
      const followRows = await db.select().from(schema.followSources).orderBy(asc(schema.followSources.id));
      const [prof] = await db.select().from(schema.profile).where(eq(schema.profile.id, 1));
      const requestRows = await db
        .select()
        .from(schema.driveRequests)
        .orderBy(desc(schema.driveRequests.createdAt), desc(schema.driveRequests.id))
        .limit(20);
      return {
        shops,
        follows: followRows.map((f) => ({
          id: f.id,
          name: f.name,
          folderUrl: f.folderUrl,
          createdAt: f.createdAt.toISOString(),
        })),
        profile: {
          displayName: prof?.displayName ?? "",
          folderUrl: prof?.folderUrl ?? "",
          myCode: await myFollowCode(ctx),
          lastExportAt: prof?.lastExportAt ? prof.lastExportAt.toISOString() : null,
        },
        driveRequests: requestRows.map((r) => ({
          id: r.id,
          kind: r.kind,
          status: r.status,
          note: r.note,
          createdAt: r.createdAt.toISOString(),
          processedAt: r.processedAt ? r.processedAt.toISOString() : null,
        })),
      };
    },
  }),

  addShop: defineAction({
    description: "店を1軒登録します。店名と感想メモだけが必須で、おすすめ度の入力欄はありません。",
    request: z.object({
      name: z.string().trim().min(1).max(120),
      memo: z.string().max(2000).default(""),
      status: z.enum(["visited", "want"]).default("visited"),
      photo: z.object({ dataBase64: z.string(), mimeType: z.string() }).optional(),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [inserted] = await db
        .insert(schema.shops)
        .values({ name: args.name, memo: args.memo, status: args.status })
        .returning();
      if (!inserted) throw new Error("登録に失敗しました。もう一度お試しください。");
      if (args.photo) {
        if (!/^image\/(jpeg|png|webp)$/.test(args.photo.mimeType)) {
          throw new Error("写真はJPEG・PNG・WebP形式のものを使ってください。");
        }
        const key = `shop-photo-${inserted.id}`;
        await ctx.blobs.put(key, Buffer.from(args.photo.dataBase64, "base64"), { contentType: args.photo.mimeType });
        await db.update(schema.shops).set({ photoBlobKey: key }).where(eq(schema.shops.id, inserted.id));
      }
      ctx.invalidateQueries();
      return { id: inserted.id };
    },
  }),

  updateShop: defineAction({
    description: "登録済みの店の店名・感想メモ・状態（行った／行きたい）を変更します。",
    request: z.object({
      id: z.number().int().positive(),
      name: z.string().trim().min(1).max(120),
      memo: z.string().max(2000),
      status: z.enum(["visited", "want"]),
    }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.shops)
        .set({ name: args.name, memo: args.memo, status: args.status })
        .where(eq(schema.shops.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteShop: defineAction({
    description: "登録済みの店を削除します。写真も一緒に消えます。",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.shops).where(eq(schema.shops.id, args.id));
      await db.delete(schema.shops).where(eq(schema.shops.id, args.id));
      if (row?.photoBlobKey) await ctx.blobs.delete(row.photoBlobKey);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  setShopPhoto: defineAction({
    description: "登録済みの店の写真を設定または差し替えます。",
    request: z.object({
      id: z.number().int().positive(),
      photo: z.object({ dataBase64: z.string(), mimeType: z.string() }),
    }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      if (!/^image\/(jpeg|png|webp)$/.test(args.photo.mimeType)) {
        throw new Error("写真はJPEG・PNG・WebP形式のものを使ってください。");
      }
      const db = ctx.db<typeof schema>();
      const key = `shop-photo-${args.id}`;
      await ctx.blobs.put(key, Buffer.from(args.photo.dataBase64, "base64"), { contentType: args.photo.mimeType });
      await db.update(schema.shops).set({ photoBlobKey: key }).where(eq(schema.shops.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  judgeShop: defineAction({
    description: "感想メモの文面からAIがおすすめ度（1〜5）とその理由を判定し、店に保存します。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ level: z.number(), reason: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.shops).where(eq(schema.shops.id, args.id));
      if (!row) throw new Error("店が見つかりませんでした。");
      if (!row.memo.trim()) throw new Error("感想メモが空なので判定できません。先に感想を書いてください。");
      const result = await ctx.inference.complete(
        `次は飲食店「${row.name}」について書かれた感想メモです。この文章の好意度・再訪意向の強さから、この店のおすすめ度を1（おすすめしない）〜5（強くおすすめ）の5段階で判定し、判定の根拠を感想の内容に即して短く述べてください。\n\n感想メモ:\n${row.memo}`,
        {
          schema: z.object({
            level: z.number().int().min(1).max(5),
            reason: z.string(),
          }),
        },
      );
      await db
        .update(schema.shops)
        .set({ aiLevel: result.level, aiReason: result.reason })
        .where(eq(schema.shops.id, args.id));
      ctx.invalidateQueries();
      return result;
    },
  }),

  aiSearch: defineAction({
    description: "自然な文章の希望に対して、登録済みの店の中から合う店をAIが選んで理由付きで返します。",
    request: z.object({ query: z.string().trim().min(1).max(300) }),
    response: z.object({
      results: z.array(z.object({ shopId: z.number(), comment: z.string() })),
      note: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.shops).orderBy(desc(schema.shops.createdAt)).limit(200);
      if (rows.length === 0) {
        return { results: [], note: "まだ店が登録されていません。" };
      }
      const list = rows
        .map((r) => {
          const bits = [
            `ID:${r.id}`,
            `店名:${r.name}`,
            `状態:${r.status === "visited" ? "行った" : "行きたい"}`,
            r.ownerName ? `登録者:${r.ownerName}` : "登録者:自分",
            r.aiLevel ? `おすすめ度:${r.aiLevel}` : "",
            r.category ? `ジャンル:${r.category}` : "",
            r.address ? `住所:${r.address}` : "",
            r.memo ? `感想:${r.memo}` : "",
          ].filter(Boolean);
          return bits.join(" / ");
        })
        .join("\n");
      const result = await ctx.inference.complete(
        `ユーザーの希望に合う店を、登録済みの店の一覧から選んでください。合う店がない場合は無理に選ばず、その旨を note に書いてください。各店には希望に合う理由を一言添えてください。\n\nユーザーの希望:\n${args.query}\n\n登録済みの店:\n${list}`,
        {
          schema: z.object({
            results: z.array(z.object({ shopId: z.number().int(), comment: z.string() })),
            note: z.string(),
          }),
        },
      );
      const validIds = new Set(rows.map((r) => r.id));
      return {
        results: result.results.filter((r) => validIds.has(r.shopId)),
        note: result.note,
      };
    },
  }),

  draftXPost: defineAction({
    description: "登録済みの店について、X投稿の下書き文をAIが生成します。投稿自体は行いません。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ text: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.shops).where(eq(schema.shops.id, args.id));
      if (!row) throw new Error("店が見つかりませんでした。");
      const result = await ctx.inference.complete(
        `飲食店「${row.name}」を紹介するX（旧Twitter）投稿の下書きを1つ作ってください。本人の感想メモの内容と口調を活かし、宣伝文句のような誇張は避けてください。140字以内に収め、店名は必ず入れてください。ハッシュタグは最大2つまでです。\n\n状態: ${row.status === "visited" ? "行った" : "行きたい店として登録"}\n住所: ${row.address ?? "不明"}\n感想メモ: ${row.memo || "（なし）"}`,
        { schema: z.object({ text: z.string() }) },
      );
      return result;
    },
  }),

  resolvePlace: defineAction({
    description: "店名と住所の手がかりから OpenStreetMap (Nominatim) で場所の候補を検索します。座標は候補の中から選ばれたものだけが保存されます。",
    request: z.object({
      id: z.number().int().positive(),
      area: z.string().trim().max(100).default(""),
    }),
    response: z.object({
      candidates: z.array(
        z.object({
          osmRef: z.string(),
          name: z.string(),
          address: z.string().nullable(),
          lat: z.number(),
          lng: z.number(),
          category: z.string().nullable(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.shops).where(eq(schema.shops.id, args.id));
      if (!row) throw new Error("店が見つかりませんでした。");
      const query = [row.name, args.area].filter(Boolean).join(" ");
      let candidates = await nominatimSearch(query, null);
      if (args.area) {
        try {
          const extra = await overpassByName(row.name, args.area, null);
          if (extra.length > 0) candidates = mergeCandidates(candidates, extra, null);
        } catch { /* keep Nominatim candidates only */ }
      }
      if (candidates.length === 0 && args.area) {
        candidates = await nominatimSearch(row.name, null);
      }
      return { candidates };
    },
  }),

  applyPlace: defineAction({
    description: "場所検索で選ばれた候補の住所・座標・ジャンルを店に保存します。",
    request: z.object({
      id: z.number().int().positive(),
      candidate: z.object({
        osmRef: z.string().max(60),
        name: z.string().max(200),
        address: z.string().max(500).nullable(),
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
        category: z.string().max(100).nullable(),
      }),
    }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.shops)
        .set({
          address: args.candidate.address,
          lat: args.candidate.lat,
          lng: args.candidate.lng,
          category: args.candidate.category,
          osmRef: args.candidate.osmRef,
        })
        .where(eq(schema.shops.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  clearPlace: defineAction({
    description: "店に保存された住所・座標を取り消します。",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.shops)
        .set({ address: null, lat: null, lng: null, category: null, osmRef: null })
        .where(eq(schema.shops.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  searchNearbyOpen: defineAction({
    description: "現在地の近くにある店を OpenStreetMap (Overpass) で検索し、営業時間から今営業中かどうかを判定して返します。",
    request: z.object({
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
      radiusM: z.number().int().min(100).max(3000).default(800),
      category: z.enum(["all", "restaurant", "ramen", "cafe", "izakaya"]).default("all"),
    }),
    response: z.object({
      places: z.array(
        z.object({
          osmRef: z.string(),
          name: z.string(),
          lat: z.number(),
          lng: z.number(),
          distanceM: z.number(),
          category: z.string().nullable(),
          cuisine: z.string().nullable(),
          address: z.string().nullable(),
          openingHours: z.string().nullable(),
          openState: z.enum(["open", "closed", "unknown"]),
          closeTime: z.string().nullable(),
        }),
      ),
      fetchedAt: z.string(),
    }),
    async handler(_ctx, args) {
      const places = await overpassNearby(args.lat, args.lng, args.radiusM, args.category);
      return { places, fetchedAt: new Date().toISOString() };
    },
  }),

  importShops: defineAction({
    description: "KML/CSVから読み取った店のリストを一括登録します。同じ登録者・同じ店名・近い場所の重複はスキップします。",
    request: z.object({
      ownerName: z.string().trim().max(60).nullable().default(null),
      items: z
        .array(
          z.object({
            name: z.string().trim().min(1).max(200),
            memo: z.string().max(2000).default(""),
            status: z.enum(["visited", "want"]).default("want"),
            lat: z.number().min(-90).max(90).nullable().default(null),
            lng: z.number().min(-180).max(180).nullable().default(null),
            address: z.string().max(500).nullable().default(null),
            category: z.string().max(100).nullable().default(null),
            openingHours: z.string().max(300).nullable().default(null),
          }),
        )
        .max(1000),
    }),
    response: z.object({ added: z.number(), skipped: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const existing = await db.select().from(schema.shops);
      const sameOwner = existing.filter((r) => (r.ownerName ?? null) === (args.ownerName ?? null));
      let added = 0;
      let skipped = 0;
      const seen = [...sameOwner];
      for (const item of args.items) {
        const dup = seen.some((r) => {
          if (r.name !== item.name) return false;
          if (item.lat !== null && item.lng !== null && r.lat !== null && r.lng !== null) {
            return haversineM(item.lat, item.lng, r.lat, r.lng) < 100;
          }
          return item.lat === null && r.lat === null;
        });
        if (dup) { skipped++; continue; }
        const [inserted] = await db
          .insert(schema.shops)
          .values({
            name: item.name,
            memo: item.memo,
            status: item.status,
            ownerName: args.ownerName,
            lat: item.lat,
            lng: item.lng,
            address: item.address,
            category: item.category,
            openingHours: item.openingHours,
          })
          .returning();
        if (inserted) { seen.push(inserted); added++; }
      }
      if (added > 0) ctx.invalidateQueries();
      return { added, skipped };
    },
  }),

  registerFollow: defineAction({
    description: "フォローコードを登録し、相手をフォロー相手として追加します。",
    request: z.object({ code: z.string().trim().min(1).max(4000) }),
    response: z.object({ name: z.string() }),
    async handler(ctx, args) {
      const payload = decodeFollowCode(args.code);
      const db = ctx.db<typeof schema>();
      const existing = await db.select().from(schema.followSources);
      if (existing.some((f) => f.folderUrl === payload.folderUrl)) {
        throw new Error(`「${payload.name}」さんはすでにフォロー済みです。`);
      }
      await db.insert(schema.followSources).values({
        name: payload.name,
        folderUrl: payload.folderUrl,
        code: args.code,
      });
      ctx.invalidateQueries();
      return { name: payload.name };
    },
  }),

  removeFollow: defineAction({
    description: "フォロー相手の登録を解除します。",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.followSources).where(eq(schema.followSources.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  saveProfile: defineAction({
    description: "自分の表示名と、共有用 Google Drive フォルダのURLを保存します。フォローコードはこの2つから生成されます。",
    request: z.object({
      displayName: z.string().trim().max(60),
      folderUrl: z.string().trim().max(1000),
    }),
    response: z.object({ myCode: z.string().nullable() }),
    async handler(ctx, args) {
      if (args.folderUrl && !/^https:\/\//.test(args.folderUrl)) {
        throw new Error("フォルダのURLは https:// で始まるものを貼ってください。");
      }
      const db = ctx.db<typeof schema>();
      await db
        .insert(schema.profile)
        .values({ id: 1, displayName: args.displayName, folderUrl: args.folderUrl })
        .onConflictDoUpdate({
          target: schema.profile.id,
          set: { displayName: args.displayName, folderUrl: args.folderUrl },
        });
      ctx.invalidateQueries();
      return { myCode: await myFollowCode(ctx) };
    },
  }),

  requestDrive: defineAction({
    description: "Drive連携の依頼を伝言板に記録します（共有フォルダ作成／店データの書き出し）。実際のDrive操作はユーザーのClaudeが後で実行し、結果を書き戻します。",
    request: z.object({
      kind: z.enum(["create_folder", "export"]),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const pending = await db
        .select()
        .from(schema.driveRequests)
        .where(eq(schema.driveRequests.status, "pending"));
      if (pending.some((r) => r.kind === args.kind)) {
        throw new Error("同じ依頼がすでに依頼中です。処理されるまでお待ちください。");
      }
      if (args.kind === "export") {
        const [prof] = await db.select().from(schema.profile).where(eq(schema.profile.id, 1));
        if (!prof?.folderUrl.trim()) {
          throw new Error("共有フォルダがまだ登録されていません。先に「共有フォルダの作成を依頼」するか、フォルダのURLを保存してください。");
        }
      }
      const [inserted] = await db
        .insert(schema.driveRequests)
        .values({ kind: args.kind, status: "pending" })
        .returning();
      if (!inserted) throw new Error("依頼の記録に失敗しました。もう一度お試しください。");
      ctx.invalidateQueries();
      return { id: inserted.id };
    },
  }),

  // ----- data-API-era actions: shop data lives behind the record API
  // ----- (client-direct); these actions only provide AI / OSM work
  // ----- over data the client passes.

  judgeByText: defineAction({
    description: "店名と感想メモを受け取り、AIがおすすめ度（1〜5）と理由を判定して返します。保存はクライアントがデータAPIへ行います。",
    request: z.object({ name: z.string().trim().min(1).max(120), memo: z.string().trim().min(1).max(2000) }),
    response: z.object({ level: z.number(), reason: z.string() }),
    async handler(_ctx, args) {
      const result = await _ctx.inference.complete(
        `次は飲食店「${args.name}」について書かれた感想メモです。この文章の好意度・再訪意向の強さから、この店のおすすめ度を1（おすすめしない）〜5（強くおすすめ）の5段階で判定し、判定の根拠を感想の内容に即して短く述べてください。\n\n感想メモ:\n${args.memo}`,
        { schema: z.object({ level: z.number().int().min(1).max(5), reason: z.string() }) },
      );
      return result;
    },
  }),

  aiSearchOver: defineAction({
    description: "クライアントが渡した店リスト（自分の店＋フォロー相手の店）の中から、自然文の希望に合う店をAIが理由付きで返します。店リストに件数上限は設けず、AIに渡す対象が1000件を超える場合は登録の新しい順に1000件までへ切り詰めて検索し、その旨を note に添えます（件数オーバーでエラーにはしません）。",
    request: z.object({
      query: z.string().trim().min(1).max(300),
      // No .max() on the array: an over-limit list must never fail
      // validation. The handler truncates to AI_SEARCH_LIMIT newest
      // shops instead.
      shops: z.array(z.object({
        id: z.string().max(200),
        name: z.string().max(200),
        memo: z.string().max(2000),
        status: z.enum(["visited", "want"]),
        ownerName: z.string().max(60).nullable(),
        aiLevel: z.number().nullable(),
        category: z.string().max(100).nullable(),
        address: z.string().max(500).nullable(),
        createdAt: z.string().max(64),
      })),
    }),
    response: z.object({
      results: z.array(z.object({ shopId: z.string(), comment: z.string() })),
      note: z.string(),
    }),
    async handler(ctx, args) {
      if (args.shops.length === 0) return { results: [], note: "まだ店が登録されていません。" };
      const AI_SEARCH_LIMIT = 1000;
      const sorted = [...args.shops].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const truncated = sorted.length > AI_SEARCH_LIMIT;
      const shops = truncated ? sorted.slice(0, AI_SEARCH_LIMIT) : sorted;
      const list = shops.map((r) => [
        `ID:${r.id}`,
        `店名:${r.name}`,
        `状態:${r.status === "visited" ? "行った" : "行きたい"}`,
        r.ownerName ? `登録者:${r.ownerName}` : "登録者:自分",
        r.aiLevel ? `おすすめ度:${r.aiLevel}` : "",
        r.category ? `ジャンル:${r.category}` : "",
        r.address ? `住所:${r.address}` : "",
        r.memo ? `感想:${r.memo}` : "",
      ].filter(Boolean).join(" / ")).join("\n");
      const result = await ctx.inference.complete(
        `ユーザーの希望に合う店を、渡された店の一覧から選んでください。合う店がない場合は無理に選ばず、その旨を note に書いてください。各店には希望に合う理由を一言添えてください。IDは一覧のIDをそのまま返してください。\n\nユーザーの希望:\n${args.query}\n\n店の一覧:\n${list}`,
        { schema: z.object({ results: z.array(z.object({ shopId: z.string(), comment: z.string() })), note: z.string() }) },
      );
      const valid = new Set(shops.map((s) => s.id));
      const note = truncated
        ? `${result.note}（登録店が${args.shops.length}件あるため、新しい順に${AI_SEARCH_LIMIT}件までを対象に検索しました）`
        : result.note;
      return { results: result.results.filter((r) => valid.has(r.shopId)), note };
    },
  }),

  draftXPostByData: defineAction({
    description: "店の情報を受け取り、X投稿の下書き文をAIが生成して返します。投稿自体は行いません。",
    request: z.object({
      name: z.string().trim().min(1).max(200),
      memo: z.string().max(2000),
      status: z.enum(["visited", "want"]),
      address: z.string().max(500).nullable(),
    }),
    response: z.object({ text: z.string() }),
    async handler(ctx, args) {
      return await ctx.inference.complete(
        `飲食店「${args.name}」を紹介するX（旧Twitter）投稿の下書きを1つ作ってください。本人の感想メモの内容と口調を活かし、宣伝文句のような誇張は避けてください。140字以内に収め、店名は必ず入れてください。ハッシュタグは最大2つまでです。\n\n状態: ${args.status === "visited" ? "行った" : "行きたい店として登録"}\n住所: ${args.address ?? "不明"}\n感想メモ: ${args.memo || "（なし）"}`,
        { schema: z.object({ text: z.string() }) },
      );
    },
  }),

  resolvePlaceByName: defineAction({
    description: "店名とエリアの手がかりから OpenStreetMap (Nominatim) で場所の候補を検索して返します。現在地が渡された場合は周辺を優先し、候補を現在地からの距離順に並べて距離も返します。保存はクライアントがデータAPIへ行います。",
    request: z.object({
      name: z.string().trim().min(1).max(200),
      area: z.string().trim().max(100).default(""),
      lat: z.number().min(-90).max(90).nullable().default(null),
      lng: z.number().min(-180).max(180).nullable().default(null),
    }),
    response: z.object({
      candidates: z.array(z.object({
        osmRef: z.string(), name: z.string(), address: z.string().nullable(),
        lat: z.number(), lng: z.number(), category: z.string().nullable(),
        distanceM: z.number().nullable(),
      })),
    }),
    async handler(_ctx, args) {
      const near = args.lat !== null && args.lng !== null ? { lat: args.lat, lng: args.lng } : null;
      const query = [args.name, args.area].filter(Boolean).join(" ");
      let candidates = await nominatimSearch(query, near);
      // Merge in direct Overpass name matches so a nearby shop that
      // Nominatim's ranking dropped (or never indexed as a search
      // result) still appears. Both merges are best-effort: a failed
      // Overpass call leaves the Nominatim candidates untouched.
      if (near) {
        try {
          candidates = mergeCandidates(candidates, await overpassNearName(args.name, near), near);
        } catch { /* keep Nominatim candidates only */ }
      }
      if (args.area) {
        try {
          const extra = await overpassByName(args.name, args.area, near);
          if (extra.length > 0) candidates = mergeCandidates(candidates, extra, near);
        } catch { /* keep the candidates found so far */ }
      }
      if (candidates.length === 0 && args.area) candidates = await nominatimSearch(args.name, near);
      return { candidates };
    },
  }),

  resolveDriveRequest: defineAction({
    description: "伝言板のDrive依頼の処理結果を書き戻します。フォルダ作成の完了時は folderUrl を渡すとプロフィールへ登録され、書き出しの完了時は最終書き出し時刻が更新されます。",
    request: z.object({
      id: z.number().int().positive(),
      status: z.enum(["done", "error"]),
      note: z.string().max(500).optional(),
      folderUrl: z.string().trim().max(1000).optional(),
    }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      const [req] = await db.select().from(schema.driveRequests).where(eq(schema.driveRequests.id, args.id));
      if (!req) throw new Error("依頼が見つかりませんでした。");
      if (req.status !== "pending") throw new Error("この依頼はすでに処理済みです。");
      const now = new Date();
      await db
        .update(schema.driveRequests)
        .set({ status: args.status, note: args.note ?? null, processedAt: now })
        .where(eq(schema.driveRequests.id, args.id));
      if (args.status === "done") {
        if (req.kind === "create_folder" && args.folderUrl) {
          if (!/^https:\/\//.test(args.folderUrl)) {
            throw new Error("フォルダのURLは https:// で始まるものを指定してください。");
          }
          const [prof] = await db.select().from(schema.profile).where(eq(schema.profile.id, 1));
          await db
            .insert(schema.profile)
            .values({ id: 1, displayName: prof?.displayName ?? "", folderUrl: args.folderUrl })
            .onConflictDoUpdate({ target: schema.profile.id, set: { folderUrl: args.folderUrl } });
        }
        if (req.kind === "export") {
          const [prof] = await db.select().from(schema.profile).where(eq(schema.profile.id, 1));
          await db
            .insert(schema.profile)
            .values({ id: 1, displayName: prof?.displayName ?? "", folderUrl: prof?.folderUrl ?? "", lastExportAt: now })
            .onConflictDoUpdate({ target: schema.profile.id, set: { lastExportAt: now } });
        }
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ----- record API proxy actions (the client's only data path) -----
  // Every client data access goes through these actions: the server
  // performs the record API calls and attaches the shared API key
  // server-side; the client never holds the key. Each mirrors one
  // client-side fs* helper in client/src/firebase.ts.

  // API-level failures are returned in-band as `error` instead of
  // thrown: the client re-throws them locally with the same message,
  // and the action itself stays a successful call rather than an
  // HTTP 500.
  fsProxyGetDoc: defineAction({
    description: "サーバー経由でデータAPIのドキュメントを1件取得します。クライアントのデータアクセスはすべてこのアクション経由で行われ、APIキーはサーバー側でのみ付与されます（クライアントはキーを持ちません）。",
    request: z.object({ path: z.string().trim().min(1).max(500) }),
    response: z.object({ data: fsDataSchema.nullable(), error: z.string().nullable() }),
    handler: async (_ctx, args): Promise<{ data: FsData | null; error: string | null }> => {
      const path = assertFsPath(args.path);
      const res = await fsServerFetch(`doc/${path}`);
      if (res.status === 404) return { data: null, error: null };
      if (!res.ok) return { data: null, error: await fsServerErrorMessage(res, "読み込み") };
      const body = (await res.json()) as { data?: FsData };
      return { data: body.data ?? null, error: null };
    },
  }),

  fsProxyList: defineAction({
    description: "サーバー経由でデータAPIのコレクションを一覧取得します。クライアントのデータアクセスはすべてこのアクション経由で行われ、APIキーはサーバー側でのみ付与されます（クライアントはキーを持ちません）。",
    request: z.object({ path: z.string().trim().min(1).max(500) }),
    response: z.object({ docs: z.array(z.object({ id: z.string(), data: fsDataSchema })), error: z.string().nullable() }),
    handler: async (_ctx, args): Promise<{ docs: { id: string; data: FsData }[]; error: string | null }> => {
      const path = assertFsPath(args.path);
      const res = await fsServerFetch(`list/${path}`);
      if (res.status === 404) return { docs: [], error: null };
      if (!res.ok) return { docs: [], error: await fsServerErrorMessage(res, "一覧の読み込み") };
      const body = (await res.json()) as { docs?: { id: string; data: FsData }[] };
      return { docs: body.docs ?? [], error: null };
    },
  }),

  fsProxySetDoc: defineAction({
    description: "サーバー経由でデータAPIのドキュメントを作成または部分更新します。クライアントのデータアクセスはすべてこのアクション経由で行われ、APIキーはサーバー側でのみ付与されます（クライアントはキーを持ちません）。",
    request: z.object({ path: z.string().trim().min(1).max(500), data: fsDataSchema }),
    response: z.object({ ok: z.boolean(), error: z.string().nullable() }),
    handler: async (_ctx, args): Promise<{ ok: boolean; error: string | null }> => {
      const path = assertFsPath(args.path);
      // The API's set replaces whole rows on some collections, so read
      // and merge first to keep the partial-update semantics callers
      // expect (the client normally merges before calling, this keeps
      // the proxy correct on its own too).
      let merged: FsData = args.data;
      const cur = await fsServerFetch(`doc/${path}`);
      if (cur.ok) {
        const body = (await cur.json()) as { data?: FsData };
        if (body.data) merged = { ...body.data, ...args.data };
      } else if (cur.status !== 404) {
        return { ok: false, error: await fsServerErrorMessage(cur, "読み込み") };
      }
      const res = await fsServerFetch(`set/${path}`, { method: "POST", body: JSON.stringify({ data: merged }) });
      if (!res.ok) return { ok: false, error: await fsServerErrorMessage(res, "保存") };
      return { ok: true, error: null };
    },
  }),

  fsProxyAddDoc: defineAction({
    description: "サーバー経由でデータAPIのコレクションにドキュメントを追加します。クライアントのデータアクセスはすべてこのアクション経由で行われ、APIキーはサーバー側でのみ付与されます（クライアントはキーを持ちません）。",
    request: z.object({
      collectionPath: z.string().trim().min(1).max(500),
      data: fsDataSchema,
      id: z.string().trim().max(200).nullable().default(null),
    }),
    response: z.object({ id: z.string(), error: z.string().nullable() }),
    handler: async (_ctx, args): Promise<{ id: string; error: string | null }> => {
      const path = assertFsPath(args.collectionPath);
      const res = await fsServerFetch(`add/${path}`, {
        method: "POST",
        body: JSON.stringify(args.id ? { data: args.data, id: args.id } : { data: args.data }),
      });
      if (!res.ok) return { id: "", error: await fsServerErrorMessage(res, "登録") };
      const body = (await res.json()) as { id?: string };
      return { id: body.id ?? args.id ?? "", error: null };
    },
  }),

  fsProxyDeleteDoc: defineAction({
    description: "サーバー経由でデータAPIのドキュメントを削除します。クライアントのデータアクセスはすべてこのアクション経由で行われ、APIキーはサーバー側でのみ付与されます（クライアントはキーを持ちません）。",
    request: z.object({ path: z.string().trim().min(1).max(500) }),
    response: z.object({ ok: z.boolean(), error: z.string().nullable() }),
    handler: async (_ctx, args): Promise<{ ok: boolean; error: string | null }> => {
      const path = assertFsPath(args.path);
      const res = await fsServerFetch(`doc/${path}`, { method: "DELETE" });
      if (!res.ok && res.status !== 404) return { ok: false, error: await fsServerErrorMessage(res, "削除") };
      return { ok: true, error: null };
    },
  }),

  // Update stamps for a set of scopes (shops:{userId},
  // requests:{userId}, profile:{userId}, picks). The client compares
  // them against the stamps stored with its on-device cache: when
  // every scope matches, the cached display is still current and the
  // startup data fetches can be skipped entirely.
  fsProxyStamps: defineAction({
    description: "サーバー経由でデータAPIの更新スタンプを取得します。スコープ（shops:{userId}、requests:{userId}、profile:{userId}、picks）ごとに、書き込みがあるたびに変わる文字列が返ります。クライアントは端末内キャッシュ保存時のスタンプと比較し、全て一致すれば起動時のデータ取得を省略します。APIキーはサーバー側でのみ付与されます。",
    request: z.object({ scopes: z.array(z.string().trim().min(1).max(200)).min(1).max(32) }),
    response: z.object({ stamps: z.record(z.string(), z.string()), error: z.string().nullable() }),
    handler: async (_ctx, args): Promise<{ stamps: Record<string, string>; error: string | null }> => {
      for (const s of args.scopes) {
        if (s !== "picks" && !/^(shops|requests|profile):[A-Za-z0-9_-]+$/.test(s)) {
          return { stamps: {}, error: "スコープが正しくありません。" };
        }
      }
      const res = await fsServerFetch(`stamps?scopes=${encodeURIComponent(args.scopes.join(","))}`);
      if (!res.ok) return { stamps: {}, error: await fsServerErrorMessage(res, "更新スタンプの取得") };
      const body = (await res.json()) as { stamps?: Record<string, unknown> };
      const stamps: Record<string, string> = {};
      for (const [k, v] of Object.entries(body.stamps ?? {})) {
        if (typeof v === "string") stamps[k] = v;
      }
      return { stamps, error: null };
    },
  }),

  // ----- diagnostics (v1.2.27, internal only) -----
  // Write-failure triage probe: performs one raw GET and one raw POST
  // against the record API with this space's key and reports each
  // attempt's outcome as a plain string (status on success, the
  // exception's name/message/cause on failure). Never throws, so the
  // caller always gets both results back. Not used by the client UI.
  diagApiProbe: defineAction({
    description: "書き込み不具合の切り分け用に、データAPIへのGETとPOSTを1回ずつ試し、それぞれの結果を文字列で返します（内部診断用）。",
    request: z.object({}),
    response: z.object({ get: z.string(), post: z.string() }),
    handler: async (): Promise<{ get: string; post: string }> => {
      const describeError = (e: unknown): string => {
        if (e instanceof Error) {
          const cause = (e as { cause?: unknown }).cause;
          const causeText =
            cause instanceof Error ? ` cause=${cause.message}` : cause != null ? ` cause=${String(cause)}` : "";
          return `${e.name}: ${e.message}${causeText}`;
        }
        return String(e);
      };
      let get = "";
      try {
        const res = await fetch(`${RECORD_API_BASE}/doc/profiles/diag-probe-doc`, {
          headers: { "X-Api-Key": RECORD_API_KEY },
          signal: AbortSignal.timeout(20000),
        });
        get = `ok status=${res.status}`;
      } catch (e) {
        get = describeError(e);
      }
      let post = "";
      try {
        const res = await fetch(`${RECORD_API_BASE}/set/profiles/diag-probe-doc`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Api-Key": RECORD_API_KEY },
          body: JSON.stringify({ data: { displayName: "diag" } }),
          signal: AbortSignal.timeout(20000),
        });
        post = `ok status=${res.status}`;
      } catch (e) {
        post = describeError(e);
      }
      return { get, post };
    },
  }),

  // ----- followers (v1.2.24) -----
  // GET /v1/followers?userId=<id> returns the users who follow that
  // user (their current profile display names), which powers the
  // follow-back list in the follow panel. Failures come back as an
  // error string so the client can quietly hide just that section.
  fetchFollowers: defineAction({
    description: "指定したユーザーをフォローしている人の一覧（userId と現在の表示名）をデータAPIから取得します。フォローバック用の一覧に使います。",
    request: z.object({ userId: z.string().trim().min(1).max(200) }),
    response: z.object({
      followers: z.array(z.object({ userId: z.string(), displayName: z.string() })),
      error: z.string().nullable(),
    }),
    handler: async (_ctx, args): Promise<{ followers: { userId: string; displayName: string }[]; error: string | null }> => {
      if (!/^[A-Za-z0-9_-]+$/.test(args.userId)) {
        return { followers: [], error: "ユーザーIDの形式が正しくありません。" };
      }
      const res = await fsServerFetch(`followers?userId=${encodeURIComponent(args.userId)}`);
      if (!res.ok) return { followers: [], error: await fsServerErrorMessage(res, "フォロワーの取得") };
      const body = (await res.json()) as { followers?: unknown };
      const followers: { userId: string; displayName: string }[] = [];
      if (Array.isArray(body.followers)) {
        for (const item of body.followers) {
          if (!item || typeof item !== "object" || Array.isArray(item)) continue;
          const rec = item as { userId?: unknown; displayName?: unknown };
          if (typeof rec.userId === "string" && rec.userId && typeof rec.displayName === "string" && rec.displayName) {
            followers.push({ userId: rec.userId, displayName: rec.displayName });
          }
        }
      }
      return { followers, error: null };
    },
  }),

  // ----- first-time registration with a dedicated API key (v1.2.16) -----
  // A brand-new user's profile is created through POST /v1/register
  // (authenticated with the space's current RECORD_API_KEY, which in a
  // freshly distributed space is a registration-only key). The API
  // creates the profile and returns that user's dedicated key. The
  // client shows the key to the user, who hands it to their Muse to
  // replace this space's RECORD_API_KEY; until that replacement (and
  // rebuild) happens, ordinary data reads with the registration-only
  // key fail with an auth error, which is how the client knows the
  // swap has not happened yet. A profile that already exists answers
  // 409, which the client treats as "already registered" and proceeds
  // with the normal load — existing users never see this flow.
  registerProfile: defineAction({
    description: "新規ユーザーのプロフィールをデータAPIの登録エンドポイントで作成し、その人専用のAPIキーを発行します。すでにプロフィールがある場合は status が exists になり、既存ユーザーは通常の読み込みに進みます。",
    request: z.object({
      userId: z.string().trim().min(1).max(200),
      displayName: z.string().trim().min(1).max(60),
    }),
    response: z.object({
      apiKey: z.string().nullable(),
      status: z.enum(["created", "exists", "error"]),
      error: z.string().nullable(),
    }),
    handler: async (_ctx, args): Promise<{ apiKey: string | null; status: "created" | "exists" | "error"; error: string | null }> => {
      if (!/^[A-Za-z0-9_-]+$/.test(args.userId)) {
        return { apiKey: null, status: "error", error: "ユーザーIDの形式が正しくありません。" };
      }
      let res: Response;
      try {
        res = await fsServerFetch("register", {
          method: "POST",
          body: JSON.stringify({ userId: args.userId, displayName: args.displayName }),
        });
      } catch (e) {
        return { apiKey: null, status: "error", error: e instanceof Error ? e.message : "登録に失敗しました。時間をおいてもう一度お試しください。" };
      }
      if (res.status === 409) {
        return { apiKey: null, status: "exists", error: null };
      }
      if (!res.ok) {
        return { apiKey: null, status: "error", error: await fsServerErrorMessage(res, "登録") };
      }
      let apiKey: string | null = null;
      try {
        const body = (await res.json()) as { apiKey?: unknown; data?: { apiKey?: unknown } | null; key?: unknown };
        const candidate = body.apiKey ?? body.data?.apiKey ?? body.key;
        if (typeof candidate === "string" && candidate) apiKey = candidate;
      } catch { /* fall through to the missing-key error below */ }
      if (!apiKey) {
        return { apiKey: null, status: "error", error: "専用キーが発行されませんでした。時間をおいてもう一度お試しください。" };
      }
      return { apiKey, status: "created", error: null };
    },
  }),

  // ----- host / visitor gating -----
  // The host is the first user who registered in this space. Their
  // profile (record-API userId + display name) is kept in the space DB so
  // every viewer of this space can tell whether they are the host or a
  // visitor. Visitors get a read-only page: the host's recommended shops
  // on a map, plus the host's follow code to copy.

  getHost: defineAction({
    description: "このスペースの家主（最初に登録したユーザー）のプロフィールを返します。まだ家主が決まっていなければ host は null です。",
    request: z.object({}),
    response: z.object({
      host: z.object({ userId: z.string(), displayName: z.string() }).nullable(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.hostProfile).where(eq(schema.hostProfile.id, 1));
      return { host: row ? { userId: row.userId, displayName: row.displayName } : null };
    },
  }),

  claimHost: defineAction({
    description: "家主がまだ決まっていない場合、呼び出したユーザーをこのスペースの家主として登録します。すでに家主がいればその家主をそのまま返します（claimed は自分が家主かどうか）。",
    request: z.object({
      userId: z.string().trim().min(1).max(100),
      displayName: z.string().trim().min(1).max(60),
    }),
    response: z.object({
      host: z.object({ userId: z.string(), displayName: z.string() }),
      claimed: z.boolean(),
    }),
    handler: async (ctx, args): Promise<{ host: { userId: string; displayName: string }; claimed: boolean }> => {
      const db = ctx.db<typeof schema>();
      const [existing] = await db.select().from(schema.hostProfile).where(eq(schema.hostProfile.id, 1));
      if (existing) {
        // Keep the host's display name fresh when the host renames.
        if (existing.userId === args.userId && existing.displayName !== args.displayName) {
          await db.update(schema.hostProfile).set({ displayName: args.displayName }).where(eq(schema.hostProfile.id, 1));
          return { host: { userId: existing.userId, displayName: args.displayName }, claimed: true };
        }
        return { host: { userId: existing.userId, displayName: existing.displayName }, claimed: existing.userId === args.userId };
      }
      await db.insert(schema.hostProfile).values({ id: 1, userId: args.userId, displayName: args.displayName });
      ctx.invalidateQueries();
      return { host: { userId: args.userId, displayName: args.displayName }, claimed: true };
    },
  }),

  // The owner's user ID is derived from this space's own slug plus a
  // short random suffix generated exactly once and stored in
  // host_profile. Every space has a different slug, so the ID names
  // "the owner of this space" — any device that opens this space and
  // finds the host_profile row restores the same identity, which is
  // what makes the same person's data appear on phone and PC alike.
  registerHost: defineAction({
    description: "このスペースの持ち主IDを発行します。IDはスペースのスラッグ＋短いサフィックスで、初回だけ生成して host_profile に保存します。すでに発行済みなら既存の持ち主をそのまま返します。",
    request: z.object({
      displayName: z.string().trim().min(1).max(60),
    }),
    response: z.object({
      host: z.object({ userId: z.string(), displayName: z.string() }),
    }),
    handler: async (ctx, args): Promise<{ host: { userId: string; displayName: string } }> => {
      const db = ctx.db<typeof schema>();
      const [existing] = await db.select().from(schema.hostProfile).where(eq(schema.hostProfile.id, 1));
      if (existing) return { host: { userId: existing.userId, displayName: existing.displayName } };
      const bytes = new Uint8Array(6);
      crypto.getRandomValues(bytes);
      const suffix = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 8);
      const userId = `${ctx.slug}-${suffix}`;
      await db.insert(schema.hostProfile).values({ id: 1, userId, displayName: args.displayName });
      ctx.invalidateQueries();
      return { host: { userId, displayName: args.displayName } };
    },
  }),
} satisfies ActionsModule;
