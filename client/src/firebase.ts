// Data access from the client, always through the space server's
// proxy actions (no direct connection to the restaurant record API,
// no API key in the client). The server performs the actual API calls
// and speaks the same document paths (profiles/{userId},
// users/{userId}/shops, ai_requests, picks) and plain camelCase field
// shapes the app has always used; photoUrl comes back as a displayable
// full URL, and a data URL written into photoUrl is stored server-side
// and replaced with a reference.

import { api } from "./api";
import type { AiShopRequest, FShop, PickRequest } from "./shopTypes";
import type { PickBoard } from "./panels";

export type Plain = string | number | boolean | null | Plain[] | { [k: string]: Plain };

function asPlainData(data: unknown): Record<string, Plain> {
  return data as Record<string, Plain>;
}

/** Partial-field upsert of a document at an exact path: fields not in
 * `data` keep their stored values. The API's set endpoint replaces
 * whole rows on some collections, so the stored document is read and
 * merged in first. */
export async function fsSetDoc(path: string, data: Record<string, Plain>): Promise<void> {
  const existing = await fsGetDoc(path);
  const merged = existing ? { ...existing, ...data } : data;
  const result = await api.fsProxySetDoc({ path, data: merged });
  if (result.error) throw new Error(result.error);
}

/** Create a document under a collection; returns the new document id. */
export async function fsAddDoc(collectionPath: string, data: Record<string, Plain>, id?: string): Promise<string> {
  const result = await api.fsProxyAddDoc({ collectionPath, data, id: id ?? null });
  if (result.error) throw new Error(result.error);
  return result.id;
}

export async function fsGetDoc(path: string): Promise<Record<string, Plain> | null> {
  const result = await api.fsProxyGetDoc({ path });
  if (result.error) throw new Error(result.error);
  return result.data === null ? null : asPlainData(result.data);
}

export async function fsList(collectionPath: string): Promise<{ id: string; data: Record<string, Plain> }[]> {
  const result = await api.fsProxyList({ path: collectionPath });
  if (result.error) throw new Error(result.error);
  return result.docs.map((d) => ({ id: d.id, data: asPlainData(d.data) }));
}

export async function fsDeleteDoc(path: string): Promise<void> {
  const result = await api.fsProxyDeleteDoc({ path });
  if (result.error) throw new Error(result.error);
}

export function newId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------- identity (local cache of the space's owner identity) ----------
// The authoritative owner record lives in the space's own server DB
// (host_profile, via the getHost/registerHost actions); localStorage
// only caches it so the app can open instantly and work offline-ish.

export interface Identity { userId: string; displayName: string }

const IDENTITY_KEY = "rr_identity_v2";
const FOLLOWS_KEY = "rr_follows_v2";
const FOLLOWS_PENDING_KEY = "rr_follows_pending_v1";
const LOCAL_PICKS_KEY = "rr_local_picks_v1";

export function loadIdentity(): Identity | null {
  try {
    const raw = localStorage.getItem(IDENTITY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Identity>;
    if (typeof parsed.userId === "string" && parsed.userId && typeof parsed.displayName === "string" && parsed.displayName) {
      return { userId: parsed.userId, displayName: parsed.displayName };
    }
  } catch { /* ignore */ }
  return null;
}

export function saveIdentity(id: Identity): void {
  localStorage.setItem(IDENTITY_KEY, JSON.stringify(id));
}

// ---------- pending dedicated API key (v1.2.16) ----------
// When a brand-new user registers, the record API issues a dedicated
// key for them. The app cannot use that key itself (the key lives in
// the space's server code), so the issued key is kept here on the
// device and shown on the key screen at every launch until the user
// hands it to their Muse and the space's key is replaced (the
// screen can be closed for the moment, but the pending key is only
// cleared once a data read succeeds with the swapped key). On a
// later launch the presence of a pending key means "check whether
// data reads work now": a successful read means the replacement
// happened and the pending key is cleared; an auth error means it
// has not, and the key screen is shown again. Existing users
// (registered before this flow existed) never have a pending key,
// so their launches are completely unaffected.

export interface PendingDedicatedKey { userId: string; apiKey: string }

const PENDING_DEDICATED_KEY = "rr_pending_dedicated_key_v1";

export function loadPendingDedicatedKey(): PendingDedicatedKey | null {
  try {
    const raw = localStorage.getItem(PENDING_DEDICATED_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingDedicatedKey>;
    if (typeof parsed.userId === "string" && parsed.userId && typeof parsed.apiKey === "string" && parsed.apiKey) {
      return { userId: parsed.userId, apiKey: parsed.apiKey };
    }
  } catch { /* ignore */ }
  return null;
}

export function savePendingDedicatedKey(pending: PendingDedicatedKey): void {
  try { localStorage.setItem(PENDING_DEDICATED_KEY, JSON.stringify(pending)); } catch { /* best effort */ }
}

export function clearPendingDedicatedKey(): void {
  try { localStorage.removeItem(PENDING_DEDICATED_KEY); } catch { /* ignore */ }
}

/** True when an error from a data read looks like an authentication
 * failure (the API refused the space's current key), as opposed to a
 * network or other failure. The server proxy words 401/403 failures
 * with 権限で拒否 in the message. */
export function isAuthError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e ?? "");
  return /権限で拒否|unauthorized|forbidden|\b401\b|\b403\b/i.test(msg);
}

export interface Follow { name: string; userId: string; code: string }

export function loadFollows(): Follow[] {
  try {
    const raw = localStorage.getItem(FOLLOWS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Follow[];
    if (!Array.isArray(parsed)) return [];
    const out: Follow[] = [];
    for (const f of parsed) {
      if (!f || typeof f.userId !== "string" || !f.userId || typeof f.name !== "string" || !f.name) continue;
      const code = typeof f.code === "string" && f.code ? f.code : encodeFollowCode(f.name, f.userId);
      out.push({ name: f.name, userId: f.userId, code });
    }
    return out;
  } catch { return []; }
}

export function saveFollows(follows: Follow[]): void {
  try { localStorage.setItem(FOLLOWS_KEY, JSON.stringify(follows)); } catch { /* cache only */ }
}

// Pending (not-yet-synced) follow list: when a follow register/remove
// updates localStorage but the profile save fails, the new list is
// also kept here. Without it, the next launch would treat the
// server's older list as authoritative and overwrite the local
// change before it could ever be retried. On the next launch a
// pending list wins over the server list: it is re-saved to the
// profile first, and only a successful save clears the marker.
export function loadPendingFollows(): Follow[] | null {
  try {
    const raw = localStorage.getItem(FOLLOWS_PENDING_KEY);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as Follow[];
    if (!Array.isArray(parsed)) return null;
    const out: Follow[] = [];
    for (const f of parsed) {
      if (!f || typeof f.userId !== "string" || !f.userId || typeof f.name !== "string" || !f.name) continue;
      const code = typeof f.code === "string" && f.code ? f.code : encodeFollowCode(f.name, f.userId);
      out.push({ name: f.name, userId: f.userId, code });
    }
    return out;
  } catch { return null; }
}

export function savePendingFollows(follows: Follow[] | null): void {
  try {
    if (follows === null) localStorage.removeItem(FOLLOWS_PENDING_KEY);
    else localStorage.setItem(FOLLOWS_PENDING_KEY, JSON.stringify(follows));
  } catch { /* best effort: the plain local cache still holds the list */ }
}

// ---------- follows on the server (profile document) ----------
// The authoritative follow list lives in the user's own profile
// document (profiles/{userId}) as a `follows` field: an array of
// {name, userId, code}. localStorage above is only an offline cache
// of the same list. Reading/writing goes through the same fs*
// helpers (and therefore the same server proxy) as every other
// profile field, so fsSetDoc's read-merge keeps displayName and the
// other profile fields untouched when only follows change, and vice
// versa.

/** Parse the `follows` field of a profile document. Returns null
 * when the document is missing or has no follows field at all (the
 * pre-server-storage state that triggers the one-time migration);
 * an array — possibly empty — when the server holds a list. */
export function parseProfileFollows(doc: Record<string, Plain> | null): Follow[] | null {
  if (!doc) return null;
  if (!("follows" in doc)) return null;
  const raw = doc.follows;
  if (!Array.isArray(raw)) return null;
  const out: Follow[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as { [k: string]: Plain };
    const name = typeof rec.name === "string" ? rec.name : "";
    const userId = typeof rec.userId === "string" ? rec.userId : "";
    if (!name || !userId) continue;
    const code = typeof rec.code === "string" && rec.code ? rec.code : encodeFollowCode(name, userId);
    out.push({ name, userId, code });
  }
  return out;
}

export function followsToPlain(follows: Follow[]): Plain {
  return follows.map((f) => ({ name: f.name, userId: f.userId, code: f.code }));
}

/** The server's follow list for this user, or null when the profile
 * has no follows field yet. Throws when the profile cannot be read
 * at all — callers fall back to the local cache in that case. */
export async function fetchFollowsFromProfile(userId: string): Promise<Follow[] | null> {
  const doc = await fsGetDoc(`profiles/${userId}`);
  return parseProfileFollows(doc);
}

/** Save the follow list into the profile document. fsSetDoc merges
 * with the stored document, so displayName etc. are preserved. The
 * write also bumps the profile scope's update stamp, which is what
 * makes the next launch's stamp check refetch friends' shops. */
export async function saveFollowsToProfile(userId: string, follows: Follow[]): Promise<void> {
  await fsSetDoc(`profiles/${userId}`, { follows: followsToPlain(follows) });
}

// Follow code v3: base64url(JSON {v:3, name, userId}) — the code names
// whose shops to read. The userId is the space-derived owner
// ID (space slug + suffix). Decoding still accepts v2 codes, whose
// userId was a random per-device ID.
export function encodeFollowCode(name: string, userId: string): string {
  const json = JSON.stringify({ v: 3, name, userId });
  const bytes = new TextEncoder().encode(json);
  let bin = "";
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeFollowCode(code: string): { name: string; userId: string } {
  try {
    const b64 = code.trim().replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as { v?: number; name?: unknown; userId?: unknown };
    if (typeof parsed.name !== "string" || !parsed.name.trim() || typeof parsed.userId !== "string" || !parsed.userId.trim()) {
      throw new Error("bad");
    }
    return { name: parsed.name.trim(), userId: parsed.userId.trim() };
  } catch {
    throw new Error("フォローコードを読み取れませんでした。コード全体がコピーできているか確認してください（旧形式のコードは使えません）。");
  }
}

// ---------- shops cache (stale-while-revalidate) ----------
// The last fully successful load (own + followed friends' shops, my
// requests, and the pickup boards) is kept on this device so the
// next launch can paint instantly from the cache while the fresh
// data loads in the background and replaces it. The cache also
// stores the API update stamps read at the start of that load: when
// the current stamps still match on every scope, the launch skips
// the data load entirely. The cache is bound to one userId: a cache
// written for a different ID is discarded on read, never shown.
// Identity lives in localStorage (above) as a cache of the space's
// owner record; follows live on the server in the profile document
// with localStorage as their offline cache. Neither is duplicated
// here — only the follow userIds at load time are stored alongside
// the stamps for the startup validation.

export interface ShopsCache {
  userId: string;
  myShops: FShop[];
  friendShops: FShop[];
  aiRequests: AiShopRequest[];
  pickRequests: PickRequest[];
  picks: PickBoard[];
  // The API update stamps read at the start of the load that produced
  // this cache, and the followed userIds at that moment. On the next
  // launch the current stamps are fetched once and compared: only
  // when every scope matches AND the follow set is unchanged is the
  // cache trusted as-is (no data fetch at all). Null when the load
  // could not read stamps (older caches have neither field) — such a
  // cache can be displayed but never validates.
  stamps: Record<string, string> | null;
  followUserIds: string[] | null;
}

const SHOPS_CACHE_KEY = "rr_shops_cache_v1";

export function loadShopsCache(userId: string): ShopsCache | null {
  try {
    const raw = localStorage.getItem(SHOPS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ShopsCache>;
    if (parsed.userId !== userId) {
      localStorage.removeItem(SHOPS_CACHE_KEY);
      return null;
    }
    if (!Array.isArray(parsed.myShops) || !Array.isArray(parsed.friendShops)) return null;
    const stamps = parsed.stamps && typeof parsed.stamps === "object" && !Array.isArray(parsed.stamps)
      ? parsed.stamps
      : null;
    const followUserIds = Array.isArray(parsed.followUserIds)
      ? parsed.followUserIds.filter((x): x is string => typeof x === "string")
      : null;
    return {
      userId,
      myShops: parsed.myShops,
      friendShops: parsed.friendShops,
      aiRequests: Array.isArray(parsed.aiRequests) ? parsed.aiRequests : [],
      pickRequests: Array.isArray(parsed.pickRequests) ? parsed.pickRequests : [],
      picks: Array.isArray(parsed.picks) ? parsed.picks : [],
      stamps,
      followUserIds,
    };
  } catch { return null; }
}

export function saveShopsCache(cache: ShopsCache): void {
  try {
    localStorage.setItem(SHOPS_CACHE_KEY, JSON.stringify(cache));
  } catch { /* storage full or unavailable: the cache is only an accelerator */ }
}

export function clearShopsCache(): void {
  try { localStorage.removeItem(SHOPS_CACHE_KEY); } catch { /* ignore */ }
}

export interface FollowerInfo { userId: string; displayName: string }

/** The users who follow `userId` (for the follow-back list), via the
 * server proxy. Returns null when the fetch failed — the caller
 * hides the followers section entirely in that case, so a failure
 * never affects the rest of the app; an empty array means the fetch
 * succeeded and there are simply no followers yet. */
export async function fetchFollowers(userId: string): Promise<FollowerInfo[] | null> {
  try {
    const result = await api.fetchFollowers({ userId });
    if (result.error) return null;
    return result.followers;
  } catch { return null; }
}

/** Current update stamps for the given scopes, or null when the
 * stamps could not be read (the caller then falls back to a full
 * load). Goes through the server proxy like every other data call. */
export async function fetchStamps(scopes: string[]): Promise<Record<string, string> | null> {
  if (scopes.length === 0) return null;
  try {
    const result = await api.fsProxyStamps({ scopes });
    if (result.error) return null;
    return result.stamps;
  } catch { return null; }
}

// Local mirror for picks, used only when the picks collection is not
// writable yet (security rules) so a pick the user just made is not lost
// on this device. Shared picks still come from the shared store.
export interface LocalPick { pick: Record<string, Plain>; items: Record<string, Plain>[] }
export function loadLocalPicks(): LocalPick[] {
  try {
    const raw = localStorage.getItem(LOCAL_PICKS_KEY);
    const parsed = raw ? (JSON.parse(raw) as LocalPick[]) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}
export function saveLocalPicks(picks: LocalPick[]): void {
  localStorage.setItem(LOCAL_PICKS_KEY, JSON.stringify(picks));
}
