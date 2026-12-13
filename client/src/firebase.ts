// Data access from the client, directly against the restaurant record
// API (no Drive, no message board, no Muse patrol). The API speaks
// the same document paths (profiles/{userId}, users/{userId}/shops,
// ai_requests, picks) and plain camelCase field shapes the app has
// always used; photoUrl comes back as a displayable full URL, and a
// data URL written into photoUrl is stored server-side and replaced
// with a reference.

import { api } from "./api";

const API_BASE = "https://restaurant-record-api.kazoo1080.workers.dev/v1";
// Shared API key for this app, embedded in the client the same way the
// previous public web config was: it authorizes this app's API access
// only and carries no account credentials.
const API_KEY = "__SHARED_API_KEY__";

export type Plain = string | number | boolean | null | Plain[] | { [k: string]: Plain };

// Fallback transport: on some desktop browsers the direct fetch from
// inside the space's embedded frame never reaches the API, even though
// the same browser can open the API URL on its own. When a direct fetch
// fails at the network level, this module switches (for the rest of the
// session) to the space server's proxy actions, which perform the same
// API calls server-side. Where the direct connection works (e.g. the
// phone app), nothing changes.
let useProxy = false;

class DirectConnectError extends Error {
  constructor() {
    super("direct connection failed");
    this.name = "DirectConnectError";
  }
}

async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(`${API_BASE}/${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", "X-Api-Key": API_KEY, ...(init?.headers ?? {}) },
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    useProxy = true;
    throw new DirectConnectError();
  }
}

async function errorFrom(res: Response, what: string): Promise<Error> {
  let detail = "";
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body.error === "string") detail = body.error;
    else if (body.error && typeof body.error === "object" && "message" in body.error) {
      detail = String((body.error as { message?: unknown }).message ?? "");
    }
  } catch { /* ignore */ }
  if (res.status === 403 || res.status === 401) {
    return new Error(`${what}が許可されませんでした。時間をおいてもう一度お試しください。`);
  }
  return new Error(`${what}に失敗しました（${res.status}）${detail ? `: ${detail}` : ""}。時間をおいてもう一度お試しください。`);
}

async function fsSetDocDirect(path: string, data: Record<string, Plain>): Promise<void> {
  const res = await apiFetch(`set/${path}`, { method: "POST", body: JSON.stringify({ data }) });
  if (!res.ok) throw await errorFrom(res, "保存");
}

async function fsAddDocDirect(collectionPath: string, data: Record<string, Plain>, id?: string): Promise<string> {
  const res = await apiFetch(`add/${collectionPath}`, {
    method: "POST",
    body: JSON.stringify(id ? { data, id } : { data }),
  });
  if (!res.ok) throw await errorFrom(res, "登録");
  const body = (await res.json()) as { id?: string };
  return body.id ?? id ?? "";
}

async function fsGetDocDirect(path: string): Promise<Record<string, Plain> | null> {
  const res = await apiFetch(`doc/${path}`);
  if (res.status === 404) return null;
  if (!res.ok) throw await errorFrom(res, "読み込み");
  const body = (await res.json()) as { data?: Record<string, Plain> };
  return body.data ?? null;
}

async function fsListDirect(collectionPath: string): Promise<{ id: string; data: Record<string, Plain> }[]> {
  const res = await apiFetch(`list/${collectionPath}`);
  if (res.status === 404) return [];
  if (!res.ok) throw await errorFrom(res, "一覧の読み込み");
  const body = (await res.json()) as { docs?: { id: string; data: Record<string, Plain> }[] };
  return body.docs ?? [];
}

async function fsDeleteDocDirect(path: string): Promise<void> {
  const res = await apiFetch(`doc/${path}`, { method: "DELETE" });
  if (!res.ok && res.status !== 404) throw await errorFrom(res, "削除");
}

// ----- proxy transport (via the space server's actions) -----

function asPlainData(data: unknown): Record<string, Plain> {
  return data as Record<string, Plain>;
}

/** Partial-field upsert of a document at an exact path: fields not in
 * `data` keep their stored values. The API's set endpoint replaces
 * whole rows on some collections, so the stored document is read and
 * merged in first — the merge happens here so both the direct and the
 * proxy transport get the same semantics. */
export async function fsSetDoc(path: string, data: Record<string, Plain>): Promise<void> {
  const existing = await fsGetDoc(path);
  const merged = existing ? { ...existing, ...data } : data;
  if (!useProxy) {
    try {
      await fsSetDocDirect(path, merged);
      return;
    } catch (e) {
      if (!(e instanceof DirectConnectError)) throw e;
    }
  }
  const result = await api.fsProxySetDoc({ path, data: merged });
  if (result.error) throw new Error(result.error);
}

/** Create a document under a collection; returns the new document id. */
export async function fsAddDoc(collectionPath: string, data: Record<string, Plain>, id?: string): Promise<string> {
  if (!useProxy) {
    try {
      return await fsAddDocDirect(collectionPath, data, id);
    } catch (e) {
      if (!(e instanceof DirectConnectError)) throw e;
    }
  }
  const result = await api.fsProxyAddDoc({ collectionPath, data, id: id ?? null });
  if (result.error) throw new Error(result.error);
  return result.id;
}

export async function fsGetDoc(path: string): Promise<Record<string, Plain> | null> {
  if (!useProxy) {
    try {
      return await fsGetDocDirect(path);
    } catch (e) {
      if (!(e instanceof DirectConnectError)) throw e;
    }
  }
  const result = await api.fsProxyGetDoc({ path });
  if (result.error) throw new Error(result.error);
  return result.data === null ? null : asPlainData(result.data);
}

export async function fsList(collectionPath: string): Promise<{ id: string; data: Record<string, Plain> }[]> {
  if (!useProxy) {
    try {
      return await fsListDirect(collectionPath);
    } catch (e) {
      if (!(e instanceof DirectConnectError)) throw e;
    }
  }
  const result = await api.fsProxyList({ path: collectionPath });
  if (result.error) throw new Error(result.error);
  return result.docs.map((d) => ({ id: d.id, data: asPlainData(d.data) }));
}

export async function fsDeleteDoc(path: string): Promise<void> {
  if (!useProxy) {
    try {
      await fsDeleteDocDirect(path);
      return;
    } catch (e) {
      if (!(e instanceof DirectConnectError)) throw e;
    }
  }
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

export interface Follow { name: string; userId: string; code: string }

export function loadFollows(): Follow[] {
  try {
    const raw = localStorage.getItem(FOLLOWS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Follow[];
    return Array.isArray(parsed) ? parsed.filter((f) => f && typeof f.userId === "string" && typeof f.name === "string") : [];
  } catch { return []; }
}

export function saveFollows(follows: Follow[]): void {
  localStorage.setItem(FOLLOWS_KEY, JSON.stringify(follows));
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
