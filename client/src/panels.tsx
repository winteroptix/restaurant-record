import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { MapViewer } from "@hatch/space-sdk/map";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import QRCode from "qrcode";
import jsQR from "jsqr";
import { directionsUrl, formatScore, FRIEND_PIN_COLOR, GroupedShopCard, groupPinColor, SectionTitle } from "./components";
import type { NearbyRequest, NearbyResult, PickRequest } from "./shopTypes";
import { registrantNames, type ShopGroup } from "./shopGroups";
import { decodeFollowCode, encodeFollowCode, fetchFollowers, fsGetDoc, fsList, type Follow, type FollowerInfo, type Identity, type Plain } from "./firebase";
import { IconCamera, IconClock, IconCopy, IconExternal, IconGlobe, IconNav, IconPhone, IconQr, IconSparkle, IconStar, IconTrash, IconUpload, IconUser, IconUsers } from "./icons";

const FIELDS = actionFields<typeof Actions>();

function escapeHtml(s: string): string {
return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]?? c));
}

// ---------- map ----------

export function MapPanel({ groups, selectedKey, onSelect, detail }: { groups: ShopGroup[]; selectedKey: string | null; onSelect: (key: string | null) => void; detail?: ReactNode }) {
// One pin per shop group: records of the same shop registered by
// different people share a single pin (the group's first record that
// carries coordinates).
const [unavailable, setUnavailable] = useState(false);
const mapped = groups.filter((g) => g.pinShop!== null);
const unmappedCount = groups.reduce((n, g) => n + (g.pinShop === null? g.shops.length: 0), 0);
// Whether any mapped group contains a friend's shop. All friends
// share one pin color and one legend entry (友人の店) — the legend
// never splits friends out by name.
const hasFriendShop = mapped.some((g) => g.shops.some((s) => s.ownerName));
const selectedIndex = selectedKey === null? null: mapped.findIndex((g) => g.key === selectedKey);
const selectedGroup = selectedKey === null? null: groups.find((g) => g.key === selectedKey)?? null;

return (
<div className="space-y-3">
{mapped.length === 0? (
<p className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4 text-sm text-[var(--dim)]">
まだ座標のある店がありません。店の詳細から「場所を調べる」で住所・座標を付けると、ここにピンが立ちます。
</p>
): unavailable? (
<p className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4 text-sm text-[var(--dim)]">
この環境では地図を表示できませんでした。下の一覧から選んでください。
</p>
): (
<MapViewer
className="h-[52vh] w-full overflow-hidden rounded-[var(--radius)] border border-[var(--border)]"
places={mapped.map((g) => ({ label: g.representative.name, lat: g.pinShop?.lat as number, lng: g.pinShop?.lng as number}))}
selectedIndex={selectedIndex === -1? null: selectedIndex}
onSelectPlace={(index) => onSelect(index === null? null: mapped[index]?.key?? null)}
onUnavailable={() => setUnavailable(true)}
marker={(place, index, selected) => {
const group = mapped[index];
const color = group? groupPinColor(group): "#888";
const size = selected? 34: 28;
// When several people registered the same shop, the pin alone
// (colored by registrant priority) looks like a single person's
// shop, so a pill-shaped badge at the pin's top-right corner —
// a person icon plus the count — shows how many distinct people
// registered it. The pill shape and icon keep it visually distinct
// from the pin itself, which is a circle holding the list number.
const people = group? registrantNames(group).length: 1;
const personIcon = `<svg width="11" height="11" viewBox="0 0 24 24" fill="#fff" aria-hidden="true" style="display:block;flex:none"><circle cx="12" cy="7.5" r="3.8"/><path d="M4.6 20.1c.8-3.3 3.7-5.1 7.4-5.1s6.6 1.8 7.4 5.1c.1.5-.3.9-.8.9H5.4c-.5 0-.9-.4-.8-.9z"/></svg>`;
const badge = people > 1
? `<span style="position:absolute;top:-7px;right:-10px;height:18px;padding:0 6px 0 4px;box-sizing:border-box;border-radius:9999px;background:#26201a;color:#fff;display:flex;align-items:center;justify-content:center;gap:2px;font-size:11px;font-weight:700;line-height:1;border:2px solid #fff;box-shadow:0 1px 3px rgba(0,0,0,.4);white-space:nowrap">${personIcon}${people}</span>`
: "";
return `<div title="${escapeHtml(place.label)}" style="position:relative;width:${size}px;height:${size}px"><div style="width:100%;height:100%;border-radius:9999px;background:${color};color:#fff;display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:700;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.35);box-sizing:border-box">${index + 1}</div>${badge}</div>`;
}}
/>
)}
<div className="flex flex-wrap gap-3 text-xs text-[var(--dim)]">
<span className="flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-full" style={{ backgroundColor: "var(--accent)"}} />自分の店（行った）</span>
<span className="flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-full" style={{ backgroundColor: "var(--accent-want)"}} />自分の店（行きたい）</span>
{hasFriendShop && (
<span className="flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-full" style={{ backgroundColor: FRIEND_PIN_COLOR}} />友人の店</span>
)}
{mapped.some((g) => registrantNames(g).length > 1) && (
<span className="flex items-center gap-1"><span className="flex h-[18px] items-center justify-center gap-0.5 rounded-full border-2 border-white px-1.5 text-[10px] font-bold text-white shadow-sm" style={{ backgroundColor: "#26201a"}}><IconUser className="h-2.5 w-2.5" strokeWidth={2.5} aria-hidden="true" />2</span>ピンの右上のバッジは登録した人数</span>
)}
</div>
{selectedGroup && (
<p className="text-sm">
選択中: <span className="font-medium">{selectedGroup.representative.name}</span>
<button type="button" onClick={() => onSelect(null)} className="ml-2 text-[var(--accent)] underline">選択を解除</button>
</p>
)}
{/* The selected shop's detail belongs directly under the map, NOT
    after the numbered list: with dozens of shops the list is several
    screens tall, so a detail rendered below it forced a scroll to the
    very end of the page (and on the phone that long scroll ended on a
    blank screen) even when the tapped pin was the first shop. */}
{detail}
<ul className="space-y-2">
{mapped.map((group, i) => (
<li key={group.key} className="flex items-center gap-2">
<span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white" style={{ backgroundColor: groupPinColor(group)}}>{i + 1}</span>
<div className="min-w-0 flex-1"><GroupedShopCard group={group} selected={selectedKey === group.key} onSelect={() => onSelect(group.key)} /></div>
</li>
))}
</ul>
{unmappedCount > 0 && (
<p className="text-xs text-[var(--dim)]">座標のない店 {unmappedCount} 件は地図に出ていません（一覧タブで見られます）。</p>
)}
</div>
);
}

// ---------- nearby search (AI request flow, v1.2.18) ----------
//
// The search itself no longer runs in the space. Pressing the search
// button only writes a kind:"nearby" document into ai_requests
// (current position, radius, and — since v1.2.21 — the user's
// free-text keyword when they typed one, replacing the old fixed
// genre select); the user's Muse picks it up
// from the chat side, finds real shops around the point with Google
// Places and web search, and writes the outcome back into the same
// document (state "done" + results, or "not_found"). This panel
// polls that document every few seconds while it is pending, shows
// staged progress with an elapsed counter like the pickup flow,
// gives up with a timeout message after about 3 minutes — but only
// after one final read of the request document at the deadline, so
// a write-back that lands right at the limit shows its results
// instead of flashing the timeout first — and never creates a
// second request while one is still fresh and pending (a repeated
// press adopts the in-flight request instead), since duplicates
// double the processor's work. Once results arrive, they are shown
// under a map of the same area:
// the current position plus one pin per shop, colored by whether
// the shop is open now, with pin taps and card taps selecting each
// other. Reopening the tab restores the last search: the panel
// reads the request documents itself on mount (and keeps adopting
// newer states from the app-level load), instead of depending on
// a single one-shot hand-off of app state (v1.2.19 — the one-shot
// adoption could consume itself on an unfinished or superseded
// request and then never show the finished results).

function distanceLabel(m: number): string {
return m < 1000? `${m}m`: `${(m / 1000).toFixed(1)}km`;
}

function nearbyHaversineM(lat1: number, lng1: number, lat2: number, lng2: number): number {
const R = 6371000;
const toRad = (d: number) => (d * Math.PI) / 180;
const dLat = toRad(lat2 - lat1);
const dLng = toRad(lng2 - lng1);
const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}

function plainStr(v: Plain | undefined): string | null {
return typeof v === "string" && v !== ""? v: null;
}
function plainNum(v: Plain | undefined): number | null {
return typeof v === "number"? v: null;
}

// Parse one results array out of a nearby request document. Entries
// without a usable name or coordinates are dropped (a pin and a
// distance cannot be shown for them); a missing distanceM is
// recomputed from the search origin so the radius filter and the
// distance sort below always have a real number to work with.
function parseNearbyResults(raw: Plain | undefined, origin: { lat: number; lng: number}): NearbyResult[] {
if (!Array.isArray(raw)) return [];
const out: NearbyResult[] = [];
for (const item of raw) {
if (!item || typeof item !== "object" || Array.isArray(item)) continue;
const rec = item as { [k: string]: Plain};
const name = plainStr(rec.name);
const lat = plainNum(rec.lat);
const lng = plainNum(rec.lng);
if (!name || lat === null || lng === null) continue;
const distanceM = plainNum(rec.distanceM) ?? nearbyHaversineM(origin.lat, origin.lng, lat, lng);
const openStateRaw = plainStr(rec.openState);
out.push({
name,
address: plainStr(rec.address),
lat,
lng,
distanceM,
category: plainStr(rec.category),
cuisine: plainStr(rec.cuisine),
googleRating: plainNum(rec.googleRating),
googleRatingCount: plainNum(rec.googleRatingCount),
openingHours: plainStr(rec.openingHours),
openState: openStateRaw === "open" || openStateRaw === "closed"? openStateRaw: "unknown",
closeTime: plainStr(rec.closeTime),
phone: plainStr(rec.phone),
website: plainStr(rec.website),
});
}
return out;
}

// Results are shown nearest-first and never beyond the searched
// radius — the processor is asked to stay inside it, but the client
// enforces it too so an over-wide answer cannot leak in.
function finishNearbyResults(results: NearbyResult[], radiusM: number): NearbyResult[] {
return results.filter((r) => r.distanceM <= radiusM).sort((a, b) => a.distanceM - b.distanceM);
}

// Pin colors by open state. Open shops take the friend green the app
// already uses for "open / done" accents; closed shops a quiet grey;
// unknown a muted amber so it reads as "check before you go".
const NEARBY_PIN_OPEN = "#3e7c43";
const NEARBY_PIN_CLOSED = "#8d8375";
const NEARBY_PIN_UNKNOWN = "#b07d2b";
const NEARBY_PIN_CURRENT = "#2563eb";

function nearbyPinColor(r: NearbyResult): string {
if (r.openState === "open") return NEARBY_PIN_OPEN;
if (r.openState === "closed") return NEARBY_PIN_CLOSED;
return NEARBY_PIN_UNKNOWN;
}

// Zoom that frames the searched radius around the current position
// (approximate fit for a phone-width map at Japanese latitudes).
function nearbyZoomForRadius(radiusM: number): number {
if (radiusM <= 500) return 15;
if (radiusM <= 800) return 14;
if (radiusM <= 1500) return 13;
return 12;
}

const NEARBY_TIMEOUT_MS = 180000;

type NearbyPhase = "idle" | "locating" | "pending" | "done" | "not_found" | "timeout" | "error";

function nearbyStageLabel(elapsedSec: number): string {
if (elapsedSec < 10) return "AIが現在地の周辺を調べています";
if (elapsedSec < 30) return "営業中かどうかを営業時間で確認しています";
if (elapsedSec < 70) return "評価や口コミ件数を集めています";
return "結果をまとめています。もう少しお待ちください";
}

// A past nearby request in the shape the restore logic works with.
// Both sources of past requests fit it: the app-level load's
// NearbyRequest (results already parsed) and a request document
// this panel read itself via nearbyFromDoc below.
interface AdoptableNearby {
id: string;
lat: number;
lng: number;
radiusM: number;
keyword: string | null;
state: string;
resultNote: string | null;
results: NearbyResult[] | null;
createdAt: string;
}

// Which past request, if any, a freshly opened panel should show:
// the newest one — resuming it while it is still fresh and pending,
// showing its outcome once it has settled. A newest request that
// has been pending past the timeout no longer blocks an older
// finished one: the finished results are what the user came back
// for, so they win over a stale spinner that will never resolve.
function pickAdoptableNearby(reqs: AdoptableNearby[]): AdoptableNearby | null {
const newest = reqs[0];
if (!newest) return null;
if (newest.state === "pending") {
if (Date.now() - new Date(newest.createdAt).getTime() < NEARBY_TIMEOUT_MS) return newest;
return reqs.find((r) => r.state === "done" || r.state === "not_found") ?? null;
}
if (newest.state === "done" || newest.state === "not_found") return newest;
return null;
}

// One nearby request document (ai_requests, kind:"nearby") read by
// this panel itself, converted to AdoptableNearby. Returns null for
// a document that is not a usable nearby request of this account.
function nearbyFromDoc(id: string, data: { [k: string]: Plain }, userId: string): AdoptableNearby | null {
if (plainStr(data.userId) !== userId) return null;
if (plainStr(data.kind) !== "nearby") return null;
const lat = plainNum(data.lat);
const lng = plainNum(data.lng);
if (lat === null || lng === null) return null;
const state = plainStr(data.state) ?? "pending";
return {
id,
lat,
lng,
radiusM: plainNum(data.radiusM) ?? 800,
keyword: plainStr(data.keyword),
state,
resultNote: plainStr(data.resultNote),
results: state === "done" ? parseNearbyResults(data.results, { lat, lng }) : null,
createdAt: plainStr(data.createdAt) ?? new Date(0).toISOString(),
};
}

export function NearbyPanel({ nearbyRequests, myUserId, onSubmitNearby, onAddWant}: {
nearbyRequests: NearbyRequest[];
myUserId: string;
onSubmitNearby: (input: { lat: number; lng: number; radiusM: number; keyword: string}) => Promise<string>;
onAddWant: (result: NearbyResult) => Promise<void>;
}) {
const [keyword, setKeyword] = useState("");
// The keyword of the search currently being waited on or shown
// (typed in this panel, or carried by a restored request), so the
// pending and result headings can name what was searched for.
const [searchedKeyword, setSearchedKeyword] = useState<string | null>(null);
const [radius, setRadius] = useState(800);
const [phase, setPhase] = useState<NearbyPhase>("idle");
const [errorMessage, setErrorMessage] = useState("");
const [origin, setOrigin] = useState<{ lat: number; lng: number} | null>(null);
const [searchedRadius, setSearchedRadius] = useState(800);
const [activeId, setActiveId] = useState<string | null>(null);
const [startedAt, setStartedAt] = useState<number | null>(null);
const [elapsedSec, setElapsedSec] = useState(0);
const [results, setResults] = useState<NearbyResult[]>([]);
const [resultNote, setResultNote] = useState<string | null>(null);
const [fetchedAt, setFetchedAt] = useState<string | null>(null);
const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
const [mapUnavailable, setMapUnavailable] = useState(false);
const [addedKeys, setAddedKeys] = useState<Set<string>>(new Set());
const [addingKey, setAddingKey] = useState<string | null>(null);
const cardRefs = useRef(new Map<number, HTMLLIElement>());
// True once the user starts a search from this panel: that search
// drives itself, and the restore logic below never overrides it.
const ownSearchRef = useRef(false);
// Synchronous in-flight guard for the search button: a second
// press in the same tick (double tap) must not start a second
// search before the phase state has had a chance to disable the
// button. Cleared whenever the phase leaves locating/pending.
const searchInFlightRef = useRef(false);
// The request id whose deadline final check has already run, so
// the check happens exactly once per search.
const timeoutCheckedRef = useRef<string | null>(null);
// The past request currently shown by the restore logic, keyed by
// request id + state so the same adoption never runs twice — while
// a request adopted as pending is adopted again in its finished
// form once a later load reports it settled.
const adoptedKeyRef = useRef<string | null>(null);

const resultKey = (r: NearbyResult) => `${r.name}|${r.lat}|${r.lng}`;

// Reflect one nearby request document's state in the panel.
// Returns true when the document has settled (done / not_found /
// error) and the phase was moved accordingly; false while it is
// still pending. Shared by the poller and by the deadline final
// check, so both read the document the same way.
const applyNearbyDoc = useCallback((doc: { [k: string]: Plain } | null): boolean => {
if (!doc || !origin) return false;
const state = typeof doc.state === "string"? doc.state: "pending";
if (state === "done") {
const parsed = parseNearbyResults(doc.results, origin);
setResults(finishNearbyResults(parsed, searchedRadius));
setFetchedAt(new Date().toISOString());
setSelectedIdx(null);
setPhase("done");
return true;
}
if (state === "not_found") {
setResultNote(plainStr(doc.resultNote));
setPhase("not_found");
return true;
}
if (state === "error") {
setErrorMessage(plainStr(doc.resultNote) ?? "検索中にエラーが発生しました。時間をおいてもう一度お試しください。");
setPhase("error");
return true;
}
return false;
}, [origin, searchedRadius]);

// The in-flight guard only spans one search: once the phase
// settles (or falls back to idle), the next press may start one.
useEffect(() => {
if (phase !== "locating" && phase !== "pending") searchInFlightRef.current = false;
}, [phase]);

// Elapsed-seconds ticker while a search is being located or
// processed; the timeout is judged off the same clock.
useEffect(() => {
if ((phase !== "locating" && phase !== "pending") || startedAt === null) return;
const update = () => setElapsedSec(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
update();
const timer = setInterval(update, 500);
return () => clearInterval(timer);
}, [phase, startedAt]);

// About 3 minutes without an answer: before showing the timeout,
// read the request document one last time. The processor's
// write-back can land right at the deadline, and a search that has
// in fact finished must show its results, not the timeout message
// (which then flipped to the results a moment later). Only a
// request still pending — or unreadable — on that final check
// gets the timeout display; the phase change tears the poller
// down either way. The check runs exactly once per request.
useEffect(() => {
if (phase !== "pending" || startedAt === null || !activeId) return;
if (Date.now() - startedAt < NEARBY_TIMEOUT_MS) return;
if (timeoutCheckedRef.current === activeId) return;
timeoutCheckedRef.current = activeId;
let cancelled = false;
void (async () => {
let settled = false;
try {
const doc = await fsGetDoc(`ai_requests/${activeId}`);
if (cancelled) return;
settled = applyNearbyDoc(doc);
} catch { /* unreadable counts as still pending: timeout below */ }
if (!cancelled && !settled) setPhase("timeout");
})();
return () => { cancelled = true; };
}, [phase, startedAt, elapsedSec, activeId, applyNearbyDoc]);

// Poll the active request document until it settles. A read failure
// is not fatal — the next tick retries — because the processor may
// be mid-write.
useEffect(() => {
if (phase !== "pending" || !activeId || !origin) return;
let cancelled = false;
const tick = async () => {
try {
const doc = await fsGetDoc(`ai_requests/${activeId}`);
if (cancelled || !doc) return;
applyNearbyDoc(doc);
} catch { /* retried on the next tick */ }
};
void tick();
const timer = setInterval(() => void tick(), 4000);
return () => { cancelled = true; clearInterval(timer);};
}, [phase, activeId, origin, applyNearbyDoc]);

// Show one past request in this panel: resume polling for a fresh
// pending one, display a finished one's results, or show why
// nothing was found.
const adoptNearby = useCallback((req: AdoptableNearby) => {
const key = `${req.id}:${req.state}`;
if (adoptedKeyRef.current === key) return;
adoptedKeyRef.current = key;
setOrigin({ lat: req.lat, lng: req.lng });
setSearchedRadius(req.radiusM);
setRadius(req.radiusM);
setSearchedKeyword(req.keyword);
if (req.keyword) setKeyword(req.keyword);
if (req.state === "pending") {
const started = new Date(req.createdAt).getTime();
setActiveId(req.id);
setStartedAt(started);
setElapsedSec(Math.max(0, Math.floor((Date.now() - started) / 1000)));
setPhase("pending");
} else if (req.state === "done") {
setResults(finishNearbyResults(req.results ?? [], req.radiusM));
setFetchedAt(req.createdAt);
setSelectedIdx(null);
setPhase("done");
} else if (req.state === "not_found") {
setResultNote(req.resultNote);
setPhase("not_found");
}
}, []);

// Adopt from the app-level load whenever it delivers a request
// this panel has not shown yet. The load repeats on a cycle, so a
// search that finished while this tab was already open is picked
// up here as well; the previous one-shot adoption missed exactly
// that case whenever the first delivery was an unfinished or
// superseded request.
useEffect(() => {
if (ownSearchRef.current) return;
const picked = pickAdoptableNearby(nearbyRequests);
if (picked) adoptNearby(picked);
}, [nearbyRequests, adoptNearby]);

// Restore directly from the request documents when this panel
// opens, instead of depending only on the app-level load having
// delivered them into props: the app-level list can be served from
// the on-device cache or predate the search, and then a finished
// search never reappeared. Read ai_requests here, take this
// account's nearby requests newest-first, and adopt the pick —
// this is what makes a finished search show again when the tab is
// reopened. The app-level adoption above stays as a second source.
useEffect(() => {
let cancelled = false;
void (async () => {
try {
const docs = await fsList("ai_requests");
if (cancelled || ownSearchRef.current) return;
const mine = docs
.map((d) => nearbyFromDoc(d.id, d.data, myUserId))
.filter((r): r is AdoptableNearby => r !== null);
mine.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
const picked = pickAdoptableNearby(mine);
if (picked) adoptNearby(picked);
} catch { /* the app-level adoption above remains as the fallback */ }
})();
return () => { cancelled = true; };
}, [myUserId, adoptNearby]);

const runSearch = () => {
// Duplicate guard (synchronous): a press while a search from this
// panel is still being located or processed starts nothing — the
// button is also disabled in those phases, but the ref closes the
// gap before the disabled state renders.
if (searchInFlightRef.current) return;
searchInFlightRef.current = true;
ownSearchRef.current = true;
setErrorMessage("");
setResultNote(null);
setSearchedKeyword(keyword.trim() !== ""? keyword.trim(): null);
if (!("geolocation" in navigator)) { searchInFlightRef.current = false; setErrorMessage("この環境では現在地を取得できません。"); return;}
setPhase("locating");
setStartedAt(Date.now());
setElapsedSec(0);
// Some webviews never call either geolocation callback; the watchdog
// guarantees the spinner stops with an explanation instead.
let settled = false;
const watchdog = setTimeout(() => {
if (settled) return;
settled = true;
setPhase("idle");
setErrorMessage("位置情報の取得がタイムアウトしました。電波の良い場所でもう一度お試しください。");
}, 12000);
navigator.geolocation.getCurrentPosition(
(pos) => {
if (settled) return;
settled = true;
clearTimeout(watchdog);
const org = { lat: pos.coords.latitude, lng: pos.coords.longitude};
setOrigin(org);
setSearchedRadius(radius);
setResults([]);
setSelectedIdx(null);
setMapUnavailable(false);
void (async () => {
// Duplicate guard (across remounts and retries): a nearby
// request that is still fresh and pending is a search already
// in flight — a second press that slipped past the panel state
// (the panel remounted, or the user retried while the first
// attempt was still being processed) must not create another
// request, which would double the processor's work. Adopt the
// in-flight request and keep waiting on it instead. The check
// is best-effort: when the documents cannot be read, fall
// through and create the request as usual.
try {
const docs = await fsList("ai_requests");
const mine = docs
.map((d) => nearbyFromDoc(d.id, d.data, myUserId))
.filter((r): r is AdoptableNearby => r !== null);
mine.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
const inFlight = mine.find((r) => r.state === "pending" && Date.now() - new Date(r.createdAt).getTime() < NEARBY_TIMEOUT_MS);
if (inFlight) {
adoptNearby(inFlight);
return;
}
} catch { /* fall through to creating the request */ }
try {
const id = await onSubmitNearby({ lat: org.lat, lng: org.lng, radiusM: radius, keyword});
setActiveId(id);
setStartedAt(Date.now());
setElapsedSec(0);
setPhase("pending");
} catch (e) {
setPhase("error");
setErrorMessage(e instanceof Error? e.message: "依頼を送信できませんでした。");
}
})();
},
() => {
if (settled) return;
settled = true;
clearTimeout(watchdog);
setPhase("idle");
setErrorMessage("現在地を取得できませんでした。位置情報の許可を確認してください。");
},
{ timeout: 10000, maximumAge: 60000},
);
};

const selectFromMap = (index: number | null) => {
// places[0] is the current position, not a shop: tapping it (or
// tapping off the pins) just clears the shop selection.
if (index === null || index === 0) { setSelectedIdx(null); return;}
const resultIdx = index - 1;
setSelectedIdx(resultIdx);
setTimeout(() => {
cardRefs.current.get(resultIdx)?.scrollIntoView({ behavior: "smooth", block: "center"});
}, 60);
};

const addWant = async (r: NearbyResult) => {
const key = resultKey(r);
setAddingKey(key);
try {
await onAddWant(r);
setAddedKeys((prev) => new Set(prev).add(key));
} catch (e) {
setErrorMessage(e instanceof Error? e.message: "追加できませんでした。");
}
setAddingKey(null);
};

const busy = phase === "locating" || phase === "pending";
const progressPct = Math.min(92, Math.round(elapsedSec * 1.5));
const selectedResult = selectedIdx === null? null: results[selectedIdx] ?? null;

return (
<div className="space-y-3">
<p className="text-sm leading-relaxed text-[var(--dim)]">
現在地の近くの店をAIが探し、営業時間から「今やっているか」を判定します。Googleの評価や口コミ件数もあわせて表示します。検索には少し時間がかかります（通常2〜3分ほど）。
</p>
<div className="space-y-2">
<label className="block text-sm">
キーワード（任意）
<input type="text" aria-label="キーワード" value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="例：ラーメン、人気の蕎麦屋、静かなカフェ" className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2" />
</label>
<label className="flex items-center gap-1.5 text-sm">
範囲
<select aria-label="検索範囲" value={radius} onChange={(e) => setRadius(Number(e.target.value))} className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5">
<option value={500}>500m</option>
<option value={800}>800m</option>
<option value={1500}>1.5km</option>
<option value={3000}>3km</option>
</select>
</label>
</div>
<button type="button" disabled={busy} onClick={runSearch} className="inline-flex items-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-2.5 font-semibold text-[var(--on-accent)] disabled:opacity-50">
<IconNav size={17} />
{phase === "locating"? "現在地を取得中…": phase === "pending"? "AIが探しています…": "現在地で今やってる店を探す"}
</button>
{errorMessage && <p role="alert" className="text-sm text-[var(--accent)]">{errorMessage}</p>}

{phase === "pending" && (
<div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4" role="status" aria-label="近くの店を検索中">
<div className="flex items-center gap-3">
<div aria-hidden="true" className="loading-spinner h-8 w-8 shrink-0 rounded-full border-[3px] border-[var(--border)] border-t-[var(--accent)]" />
<div className="min-w-0">
<p className="text-sm font-medium">{nearbyStageLabel(elapsedSec)}</p>
{searchedKeyword && <p className="mt-0.5 text-sm">『{searchedKeyword}』で検索中</p>}
<p className="mt-0.5 text-xs text-[var(--dim)]">{elapsedSec}秒経過 ・ 結果が出ると、この下に地図と一緒に表示されます</p>
</div>
</div>
<div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-[var(--surface-alt)]" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progressPct} aria-label="検索の進み具合">
<div className="loading-bar-fill h-full rounded-full bg-[var(--accent)]" style={{ width: `${progressPct}%`}} />
</div>
</div>
)}
{phase === "timeout" && (
<p className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4 text-sm leading-relaxed text-[var(--dim)]" role="status">
3分ほど待っても結果が返ってきませんでした。通信環境を確認して、もう一度お試しください。処理が終わっていれば、次にこの画面を開いたときに結果が表示されます。
</p>
)}
{phase === "not_found" && (
<div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4" role="status">
<p className="text-sm font-medium">{searchedKeyword? `『${searchedKeyword}』は範囲内に見つかりませんでした`: "範囲内に店が見つかりませんでした"}</p>
{resultNote
? <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-[var(--dim)]">{resultNote}</p>
: <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">範囲を広げるか、キーワードを変えてもう一度お試しください。</p>}
</div>
)}

{phase === "done" && origin && (
<div className="space-y-3">
{searchedKeyword && <p className="text-base font-semibold">『{searchedKeyword}』の検索結果</p>}
{fetchedAt && <p className="text-xs text-[var(--dim)]">{new Date(fetchedAt).toLocaleString("ja-JP")} 時点の情報です。近い順に {results.length} 件を表示しています。</p>}
{results.length === 0? (
<p className="text-sm text-[var(--dim)]">範囲内に店が見つかりませんでした。範囲を広げてお試しください。</p>
): (
<>
{mapUnavailable? (
<p className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4 text-sm text-[var(--dim)]">
この環境では地図を表示できませんでした。下の一覧から選んでください。
</p>
): (
<MapViewer
className="h-[46vh] w-full overflow-hidden rounded-[var(--radius)] border border-[var(--border)]"
places={[{ label: "現在地", lat: origin.lat, lng: origin.lng}, ...results.map((r) => ({ label: r.name, lat: r.lat, lng: r.lng}))]}
center={origin}
zoom={nearbyZoomForRadius(searchedRadius)}
selectedIndex={selectedIdx === null? null: selectedIdx + 1}
onSelectPlace={selectFromMap}
onUnavailable={() => setMapUnavailable(true)}
marker={(place, index, selected) => {
if (index === 0) {
return `<div title="現在地" style="position:relative;width:22px;height:22px"><div style="width:100%;height:100%;border-radius:9999px;background:${NEARBY_PIN_CURRENT};border:3px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.4);box-sizing:border-box"></div></div>`;
}
const r = results[index - 1];
const color = r? nearbyPinColor(r): "#888";
const size = selected? 34: 28;
return `<div title="${escapeHtml(place.label)}" style="position:relative;width:${size}px;height:${size}px"><div style="width:100%;height:100%;border-radius:9999px;background:${color};color:#fff;display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:700;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.35);box-sizing:border-box">${index}</div></div>`;
}}
/>
)}
<div className="flex flex-wrap gap-3 text-xs text-[var(--dim)]">
<span className="flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-full" style={{ backgroundColor: NEARBY_PIN_CURRENT}} />現在地</span>
<span className="flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-full" style={{ backgroundColor: NEARBY_PIN_OPEN}} />営業中</span>
<span className="flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-full" style={{ backgroundColor: NEARBY_PIN_CLOSED}} />営業時間外</span>
<span className="flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-full" style={{ backgroundColor: NEARBY_PIN_UNKNOWN}} />営業状況は不明</span>
</div>
{selectedResult && (
<p className="text-sm">
選択中: <span className="font-medium">{selectedResult.name}</span>
<button type="button" onClick={() => setSelectedIdx(null)} className="ml-2 text-[var(--accent)] underline">選択を解除</button>
</p>
)}
<ul className="space-y-2">
{results.map((place, i) => {
const key = resultKey(place);
const selected = selectedIdx === i;
const websiteHref = place.website && /^https?:\/\//i.test(place.website.trim())? place.website.trim(): null;
const directionsQuery = place.address? `${place.name} ${place.address}`: `${place.lat},${place.lng}`;
return (
<li
key={key}
ref={(el) => { if (el) cardRefs.current.set(i, el); else cardRefs.current.delete(i);}}
className={`rounded-[var(--radius)] border bg-[var(--surface)] p-3 shadow-sm ${selected? "border-[var(--accent)] ring-1 ring-[var(--accent)]": "border-[var(--border)]"}`}
>
<button type="button" onClick={() => setSelectedIdx(selected? null: i)} aria-label={`${place.name}を地図で選ぶ`} aria-pressed={selected} className="block w-full text-left">
<div className="flex items-start gap-2">
<span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white" style={{ backgroundColor: nearbyPinColor(place)}}>{i + 1}</span>
<div className="min-w-0 flex-1">
<div className="flex items-baseline justify-between gap-2">
<span className="font-display text-base font-semibold">{place.name}</span>
<span className="shrink-0 text-xs text-[var(--dim)]">{distanceLabel(place.distanceM)}</span>
</div>
<div className="mt-1 flex flex-wrap items-center gap-2 text-sm">
{place.openState === "open" && <span className="rounded-full bg-[var(--accent-friend)] px-2 py-0.5 text-xs font-semibold text-white">営業中{place.closeTime? `（${place.closeTime}まで）`: ""}</span>}
{place.openState === "closed" && <span className="rounded-full bg-[var(--dim)] px-2 py-0.5 text-xs font-semibold text-white">営業時間外</span>}
{place.openState === "unknown" && <span className="rounded-full border border-[var(--border)] px-2 py-0.5 text-xs">営業状況は不明</span>}
{(place.cuisine ?? place.category) && <span className="text-xs text-[var(--dim)]">{place.cuisine ?? place.category}</span>}
</div>
</div>
</div>
</button>
{place.googleRating !== null && (
<p className="mt-1.5">
<span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-alt)] px-2.5 py-1 text-sm">
<IconStar size={14} className="text-[var(--accent)]" />
<span className="text-xs font-medium text-[var(--dim)]">Google評価</span>
<span className="font-semibold">{formatScore(place.googleRating)}</span>
{place.googleRatingCount !== null && <span className="text-xs text-[var(--dim)]">（{place.googleRatingCount.toLocaleString("ja-JP")}件）</span>}
</span>
</p>
)}
{place.openingHours && <p className="mt-1.5 flex items-start gap-1 text-xs text-[var(--dim)]"><IconClock size={13} className="mt-0.5 shrink-0" /><span className="whitespace-pre-wrap">営業時間: {place.openingHours}</span></p>}
{place.address && <p className="mt-0.5 text-xs text-[var(--dim)]">{place.address}</p>}
{(place.phone || websiteHref) && (
<p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
{place.phone && <a href={`tel:${place.phone.replace(/[^0-9+]/g, "")}`} className="inline-flex items-center gap-1 underline"><IconPhone size={12} />{place.phone}</a>}
{websiteHref && <a href={websiteHref} target="_blank" rel="noopener" className="inline-flex items-center gap-1 underline"><IconGlobe size={12} />公式サイト</a>}
</p>
)}
<div className="mt-2 flex gap-2">
<a href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(directionsQuery)}`} target="_blank" rel="noopener" className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-medium">ルート案内</a>
{addedKeys.has(key)? (
<span className="rounded-lg bg-[var(--surface-alt)] px-3 py-1.5 text-sm text-[var(--dim)]">行きたい店に追加済み</span>
): (
<button type="button" disabled={addingKey === key} onClick={() => void addWant(place)} className="rounded-lg border border-[var(--accent-want)] px-3 py-1.5 text-sm font-medium text-[var(--accent-want)] disabled:opacity-50">行きたい店に追加</button>
)}
</div>
</li>
);
})}
</ul>
</>
)}
</div>
)}
</div>
);
}

// ---------- outing picks ----------

// One shop inside a finished pickup board (picks/{pickId}.shops).
// The fields mirror what the chat-side AI processor writes after it
// identifies real shops (Google Places etc.) for a pick request.
export interface PickItem {
id: string;
name: string;
address: string | null;
lat: number;
lng: number;
googlePlaceId: string | null;
googleRating: number | null;
googleRatingCount: number | null;
tabelogScore: number | null;
tabelogUrl: string | null;
nearestStation: string | null;
priceRange: string | null;
phone: string | null;
website: string | null;
photoUrl: string | null;
// Short recommendation note (the shop's features / signature dishes,
// 1–2 sentences) the AI processor writes so the list can be judged
// at a glance, plus the shop's opening hours text. Either may be
// missing on boards written before these fields existed.
note: string | null;
openingHours: string | null;
}

export interface PickBoard {
id: string;
ownerId: string;
ownerName: string;
area: string;
genre: string;
condition: string;
createdAt: string;
expiresAt: string;
items: PickItem[];
// userIds this board is shared with. null means the field is absent
// on the document (boards written before sharing selection existed):
// those stay visible to all of the owner's followers, as before.
// An empty array means the owner shares it with nobody.
sharedWith: string[] | null;
}

export const TTL_OPTIONS = [
{ hours: 24, label: "24時間"},
{ hours: 48, label: "2日"},
{ hours: 72, label: "3日"},
{ hours: 120, label: "5日"},
{ hours: 168, label: "1週間"},
] as const;

const GENRE_LABELS: Record<string, string> = { all: "すべて", restaurant: "レストラン", ramen: "ラーメン", cafe: "カフェ・軽食", izakaya: "居酒屋・バー"};

function remainingLabel(expiresAt: string): string {
const ms = new Date(expiresAt).getTime() - Date.now();
if (ms <= 0) return "期限切れ";
const hours = Math.floor(ms / 3600000);
if (hours >= 24) return `あと${Math.floor(hours / 24)}日${hours % 24}時間で消えます`;
if (hours >= 1) return `あと${hours}時間${Math.floor((ms % 3600000) / 60000)}分で消えます`;
return `あと${Math.max(1, Math.floor(ms / 60000))}分で消えます`;
}

const PICK_STATE_LABELS: Record<string, string> = {
pending: "作成中",
done: "作成完了",
not_found: "見つかりませんでした",
};

// Chip-style multi-select for choosing which followed friends a
// pickup is shared with. Starts empty: nobody is shared with until
// the user taps a chip.
function ShareChips({ follows, selected, onToggle, idPrefix }: {
follows: Follow[];
selected: string[];
onToggle: (userId: string) => void;
idPrefix: string;
}) {
return (
<div className="flex flex-wrap gap-2" role="group" aria-label="共有先の選択">
{follows.map((f) => {
const on = selected.includes(f.userId);
return (
<button key={f.userId} type="button" id={`${idPrefix}-${f.userId}`} aria-pressed={on} onClick={() => onToggle(f.userId)}
className={`rounded-full border px-3 py-1.5 text-sm font-medium ${on ? "border-transparent text-white" : "border-[var(--border)] text-[var(--dim)]"}`}
style={on ? { backgroundColor: "var(--accent-friend)" } : undefined}>
{f.name}さん
</button>
);
})}
</div>
);
}

// Display label for who a board/request is shared with. null means
// the sharedWith field is absent (legacy boards: shared with all
// followers). Ids that no longer resolve to a followed friend fall
// back to a plain "共有中" marker.
function sharedWithLabel(sharedWith: string[] | null, follows: Follow[]): string {
if (sharedWith === null) return "フォロー相手全員に共有中";
if (sharedWith.length === 0) return "自分のみ（共有なし）";
const parts = sharedWith.map((uid) => {
const f = follows.find((x) => x.userId === uid);
return f ? `${f.name}さん` : "共有中";
});
return `共有先: ${parts.join("、")}`;
}

export function PicksPanel({
picks,
pickRequests,
myUserId,
follows,
savedKeys,
submitPickRequest,
deletePickRequest,
deletePick,
updatePickSharedWith,
saveItemAsWant,
}: {
picks: PickBoard[];
pickRequests: PickRequest[];
myUserId: string;
follows: Follow[];
savedKeys: Set<string>;
submitPickRequest: (input: { area: string; genre: string; condition: string; durationHours: number; sharedWith: string[] }) => Promise<void>;
deletePickRequest: (request: PickRequest) => Promise<void>;
deletePick: (pick: PickBoard) => Promise<void>;
updatePickSharedWith: (pick: PickBoard, sharedWith: string[]) => Promise<void>;
saveItemAsWant: (item: PickItem) => Promise<void>;
}) {
const [area, setArea] = useState("");
const [genre, setGenre] = useState<"all" | "restaurant" | "ramen" | "cafe" | "izakaya">("all");
const [note, setNote] = useState("");
const [ttlHours, setTtlHours] = useState<number>(24);
const [shareSelection, setShareSelection] = useState<string[]>([]);
const [message, setMessage] = useState("");
const [savingKey, setSavingKey] = useState<string | null>(null);
const [confirmingRequestId, setConfirmingRequestId] = useState<string | null>(null);
const [editingSharePickId, setEditingSharePickId] = useState<string | null>(null);
const [shareDraft, setShareDraft] = useState<string[]>([]);

const toggleIn = (list: string[], uid: string) => (list.includes(uid) ? list.filter((x) => x !== uid) : [...list, uid]);

const submit = useMutation({
mutationFn: () => submitPickRequest({ area: area.trim(), genre, condition: note.trim(), durationHours: ttlHours, sharedWith: shareSelection }),
onSuccess: () => {
setMessage("依頼を送信しました。AIが作成中です。完成すると下の一覧に自動で出ます。");
setArea(""); setNote(""); setShareSelection([]);
},
onError: (e) => setMessage(e instanceof Error? e.message: "依頼を送信できませんでした。"),
});

const saveShare = useMutation({
mutationFn: (pick: PickBoard) => updatePickSharedWith(pick, shareDraft),
onSuccess: () => {
setEditingSharePickId(null);
setMessage("共有先を変更しました。");
},
onError: (e) => setMessage(e instanceof Error? e.message: "共有先を変更できませんでした。"),
});

const remove = useMutation({
mutationFn: (pick: PickBoard) => deletePick(pick),
onError: (e) => setMessage(e instanceof Error? e.message: "削除できませんでした。"),
});

const saveOne = async (pick: PickBoard, item: PickItem) => {
setSavingKey(`${pick.id}:${item.id}`);
try { await saveItemAsWant(item);} catch (e) { setMessage(e instanceof Error? e.message: "保存できませんでした。");}
setSavingKey(null);
};

return (
<div className="space-y-4">
<section className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
<SectionTitle>新しいピックアップを作る</SectionTitle>
<p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
エリアと条件を伝えると、店の登録と同じAI検索で実在する店を候補に選びます。作成には少し時間がかかります（通常2〜3分ほど）。作ったリストは、共有先に選んだ相手にだけ共有されます（選ばなければ自分だけです）。選んだ期限が過ぎると自動で消えます。残したい店は「行きたいに保存」してください。
</p>
<div className="mt-3 space-y-3">
<div>
<label htmlFor="pick-area" className="mb-1 block text-sm font-medium">エリア</label>
<input id="pick-area" value={area} maxLength={100} onChange={(e) => setArea(e.target.value)} placeholder="例: 新宿駅周辺" className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2" />
</div>
<div className="flex flex-wrap gap-3">
<label className="flex items-center gap-1.5 text-sm">
ジャンル
<select aria-label="ピックアップのジャンル" value={genre} onChange={(e) => setGenre(e.target.value as typeof genre)} className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5">
<option value="all">すべて</option>
<option value="restaurant">レストラン</option>
<option value="ramen">ラーメン</option>
<option value="cafe">カフェ・軽食</option>
<option value="izakaya">居酒屋・バー</option>
</select>
</label>
<label className="flex items-center gap-1.5 text-sm">
保存期限
<select aria-label="保存期限" value={ttlHours} onChange={(e) => setTtlHours(Number(e.target.value))} className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5">
{TTL_OPTIONS.map((o) => <option key={o.hours} value={o.hours}>{o.label}</option>)}
</select>
</label>
</div>
<div>
<label htmlFor="pick-note" className="mb-1 block text-sm font-medium">ひとこと条件（任意）</label>
<input id="pick-note" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="例: ランチ向き、静かに話せる、地元の名物が食べたい" className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2" />
</div>
<div>
<p className="mb-1 text-sm font-medium">共有先（任意）</p>
{follows.length === 0 ? (
<p className="text-sm text-[var(--dim)]">共有先はフォローした相手から選べます。今は自分だけに表示されます。</p>
) : (
<>
<ShareChips follows={follows} selected={shareSelection} onToggle={(uid) => setShareSelection((prev) => toggleIn(prev, uid))} idPrefix="pick-share" />
<p className="mt-1 text-xs text-[var(--dim)]">{shareSelection.length === 0 ? "未選択です。このピックアップは自分だけに表示されます。" : `${shareSelection.length}人に共有します。`}</p>
</>
)}
</div>
<button type="button" disabled={submit.isPending ||!area.trim()} onClick={() => { setMessage(""); submit.mutate();}} className="inline-flex items-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-2.5 font-semibold text-[var(--on-accent)] disabled:opacity-50">
<IconSparkle size={17} />
{submit.isPending? "送信中…": "AIにピックアップを依頼する"}
</button>
{message && <p role="status" className="text-sm text-[var(--dim)]">{message}</p>}
</div>
</section>

{pickRequests.length > 0 && (
<section aria-label="ピックアップの依頼" className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
<SectionTitle>ピックアップの依頼</SectionTitle>
<ul className="mt-2 space-y-1.5">
{pickRequests.map((r) => (
<li key={r.id} className="flex items-start justify-between gap-2 rounded-lg border border-[var(--border)] px-2.5 py-2">
<div className="min-w-0">
<p className="text-sm font-medium leading-snug">
{r.area}
<span className="ml-1.5 text-xs font-normal text-[var(--dim)]">{GENRE_LABELS[r.genre]?? r.genre}{r.condition && ` ・ ${r.condition}`}</span>
</p>
<p className="mt-0.5 text-xs text-[var(--dim)]">{new Date(r.createdAt).toLocaleString("ja-JP")}に依頼 ・ 保存期限 {r.durationHours}時間 ・ {sharedWithLabel(r.sharedWith, follows)}</p>
{r.state === "pending" && <p className="mt-0.5 text-xs text-[var(--dim)]">AIが作成中です。完成すると下の一覧に出ます。</p>}
{r.state === "not_found" && (r.resultNote
? <p className="mt-0.5 whitespace-pre-wrap text-xs leading-relaxed text-[var(--dim)]">{r.resultNote}</p>
: <p className="mt-0.5 text-xs text-[var(--dim)]">候補が見つかりませんでした。エリアや条件を変えて、もう一度依頼してみてください。</p>)}
{r.state === "done" && <p className="mt-0.5 text-xs text-[var(--dim)]">ピックアップは下の一覧に出ています（期限切れの場合は消えています）。</p>}
{r.state !== "pending" && r.state !== "done" && r.state !== "not_found" && r.resultNote && <p className="mt-0.5 whitespace-pre-wrap text-xs leading-relaxed text-[var(--dim)]">{r.resultNote}</p>}
</div>
<div className="flex shrink-0 flex-col items-end gap-1.5">
<span className={`rounded-full px-2 py-0.5 text-xs font-medium ${r.state === "done" ? "text-white" : "border border-[var(--border)] text-[var(--dim)]"}`} style={r.state === "done" ? { backgroundColor: "var(--accent-friend)"} : undefined}>
{PICK_STATE_LABELS[r.state]?? r.state}
</span>
{confirmingRequestId === r.id? (
<span className="flex gap-1">
<button type="button" onClick={() => { setConfirmingRequestId(null); void deletePickRequest(r).catch((e) => setMessage(e instanceof Error? e.message: "依頼を削除できませんでした。"));}} className="rounded-md border border-[var(--accent)] px-2 py-1 text-xs font-medium text-[var(--accent)]">削除する</button>
<button type="button" onClick={() => setConfirmingRequestId(null)} className="rounded-md border border-[var(--border)] px-2 py-1 text-xs text-[var(--dim)]">やめる</button>
</span>
): (
<button type="button" aria-label={`依頼「${r.area}」を削除`} onClick={() => setConfirmingRequestId(r.id)} className="rounded-md border border-[var(--border)] px-2 py-1 text-xs text-[var(--dim)]">履歴を削除</button>
)}
</div>
</li>
))}
</ul>
</section>
)}

{picks.length === 0? (
<p className="rounded-[var(--radius)] border border-dashed border-[var(--border)] bg-[var(--surface)] p-5 text-center text-sm text-[var(--dim)]">
共有中のピックアップはまだありません。お出かけ前に上のフォームから依頼できます。
</p>
): (
picks.map((pick) => (
<section key={pick.id} className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
<div className="flex items-start justify-between gap-2">
<div>
<h3 className="font-display text-base font-semibold">{pick.area} のピックアップ</h3>
<p className="mt-0.5 text-xs text-[var(--dim)]">
{pick.ownerId === myUserId? "自分": `${pick.ownerName}さん`} が作成 ・ {new Date(pick.createdAt).toLocaleString("ja-JP")} ・ ジャンル: {GENRE_LABELS[pick.genre]?? pick.genre}
{pick.condition && ` ・ 条件: ${pick.condition}`}
</p>
</div>
<span className="shrink-0 rounded-full bg-[var(--surface-alt)] px-2 py-0.5 text-xs font-medium">{remainingLabel(pick.expiresAt)}</span>
</div>
<p className="mt-1 text-xs text-[var(--dim)]">{new Date(pick.expiresAt).toLocaleString("ja-JP")} に自動で消えます。</p>
{pick.ownerId === myUserId && (
<p className="mt-0.5 text-xs text-[var(--dim)]">{sharedWithLabel(pick.sharedWith, follows)}</p>
)}
{pick.ownerId === myUserId && (
<div className="mt-2">
{editingSharePickId === pick.id ? (
<div className="rounded-lg border border-[var(--border)] p-3">
<p className="mb-2 text-sm font-medium">共有先を選ぶ</p>
{follows.length === 0 ? (
<p className="text-sm text-[var(--dim)]">共有先はフォローした相手から選べます。</p>
) : (
<ShareChips follows={follows} selected={shareDraft} onToggle={(uid) => setShareDraft((prev) => toggleIn(prev, uid))} idPrefix={`pick-share-edit-${pick.id}`} />
)}
<div className="mt-3 flex gap-2">
<button type="button" disabled={saveShare.isPending} onClick={() => saveShare.mutate(pick)} className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50">
{saveShare.isPending ? "保存中…" : "共有先を保存"}
</button>
<button type="button" onClick={() => setEditingSharePickId(null)} className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--dim)]">やめる</button>
</div>
</div>
) : (
<button type="button" onClick={() => { setShareDraft(pick.sharedWith ?? follows.map((f) => f.userId)); setEditingSharePickId(pick.id); }} className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--dim)]">
<IconUsers size={14} /> 共有先を変更
</button>
)}
</div>
)}
<ul className="mt-3 space-y-2">
{pick.items.map((item) => {
const key = `${pick.id}:${item.id}`;
const saved = (item.googlePlaceId !== null && savedKeys.has(item.googlePlaceId)) || savedKeys.has(`name:${item.name}`);
const tabelogHref = item.tabelogUrl && /^https?:\/\//i.test(item.tabelogUrl.trim()) ? item.tabelogUrl.trim() : null;
return (
<li key={item.id} className="overflow-hidden rounded-lg border border-[var(--border)]">
{item.photoUrl && <img src={item.photoUrl} alt={`${item.name}の写真`} loading="lazy" decoding="async" className="h-44 w-full object-cover" />}
<div className="p-3">
<div className="flex items-baseline justify-between gap-2">
<span className="font-medium">{item.name}</span>
</div>
{item.note && (
<p className="mt-1.5 text-sm leading-relaxed">
<span className="mr-1.5 inline-flex translate-y-0.5 text-[var(--accent)]"><IconSparkle size={14} /></span>
{item.note}
</p>
)}
{(item.googleRating !== null || item.tabelogScore !== null || tabelogHref) && (
<div className="mt-1.5 flex flex-wrap gap-2">
{item.googleRating !== null && (
<span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-alt)] px-2.5 py-1 text-sm">
<IconStar size={14} className="text-[var(--accent)]" />
<span className="text-xs font-medium text-[var(--dim)]">Google評価</span>
<span className="font-semibold">{formatScore(item.googleRating)}</span>
{item.googleRatingCount !== null && <span className="text-xs text-[var(--dim)]">（{item.googleRatingCount.toLocaleString("ja-JP")}件）</span>}
</span>
)}
{(item.tabelogScore !== null || tabelogHref) && (
<span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-alt)] px-2.5 py-1 text-sm">
<IconStar size={14} className="text-[var(--accent)]" />
<span className="text-xs font-medium text-[var(--dim)]">食べログ</span>
{item.tabelogScore !== null && (tabelogHref ? (
<a href={tabelogHref} target="_blank" rel="noopener" aria-label={`${item.name}の食べログページを開く`} className="font-semibold text-[var(--accent-want)] underline">{formatScore(item.tabelogScore)}</a>
) : (
<span className="font-semibold">{formatScore(item.tabelogScore)}</span>
))}
{item.tabelogScore === null && tabelogHref && (
<a href={tabelogHref} target="_blank" rel="noopener" aria-label={`${item.name}の食べログページを開く`} className="inline-flex items-center gap-0.5 text-xs font-medium text-[var(--accent-want)] underline">
ページを開く
<IconExternal size={12} className="shrink-0" />
</a>
)}
</span>
)}
</div>
)}
{(item.nearestStation || item.priceRange) && <p className="mt-0.5 text-xs text-[var(--dim)]">{[item.nearestStation, item.priceRange].filter(Boolean).join(" ・ ")}</p>}
{item.openingHours && <p className="mt-0.5 flex items-start gap-1 text-xs text-[var(--dim)]"><IconClock size={13} className="mt-0.5 shrink-0" /><span className="whitespace-pre-wrap">{item.openingHours}</span></p>}
{item.address && <p className="mt-0.5 text-xs text-[var(--dim)]">{item.address}</p>}
{(item.phone || item.website) && (
<p className="mt-0.5 flex flex-wrap gap-x-3 text-xs">
{item.phone && <a href={`tel:${item.phone.replace(/[^0-9+]/g, "")}`} className="underline">{item.phone}</a>}
{item.website && /^https:\/\//.test(item.website) && <a href={item.website} target="_blank" rel="noopener" className="underline">公式サイト</a>}
</p>
)}
<div className="mt-2 flex gap-2">
<a href={directionsUrl(item)} target="_blank" rel="noopener" className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-medium">ルート案内</a>
{saved? (
<span className="rounded-lg bg-[var(--surface-alt)] px-3 py-1.5 text-sm text-[var(--dim)]">行きたいに保存済み</span>
): (
<button type="button" disabled={savingKey === key} onClick={() => void saveOne(pick, item)} className="rounded-lg border border-[var(--accent-want)] px-3 py-1.5 text-sm font-medium text-[var(--accent-want)] disabled:opacity-50">
{savingKey === key? "保存中…": "行きたいに保存"}
</button>
)}
</div>
</div>
</li>
);
})}
</ul>
{pick.ownerId === myUserId && (
<div className="mt-3">
<button type="button" disabled={remove.isPending} onClick={() => remove.mutate(pick)} className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--dim)] disabled:opacity-50">
<IconTrash size={14} /> このピックアップを削除する
</button>
</div>
)}
</section>
))
)}
</div>
);
}

// ---------- follow ----------

function decodeQrFromImageData(imageData: ImageData): string | null {
const result = jsQR(imageData.data, imageData.width, imageData.height);
return result?.data?? null;
}

async function decodeQrFromFile(file: File): Promise<string | null> {
const bitmap = await createImageBitmap(file);
const canvas = document.createElement("canvas");
const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
canvas.width = Math.round(bitmap.width * scale);
canvas.height = Math.round(bitmap.height * scale);
const context = canvas.getContext("2d");
if (!context) return null;
context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
return decodeQrFromImageData(context.getImageData(0, 0, canvas.width, canvas.height));
}

function QrScanner({ onCode}: { onCode: (code: string) => void}) {
const videoRef = useRef<HTMLVideoElement>(null);
const streamRef = useRef<MediaStream | null>(null);
const rafRef = useRef<number>(0);
const [live, setLive] = useState(false);
const [note, setNote] = useState("");

const stop = () => {
cancelAnimationFrame(rafRef.current);
streamRef.current?.getTracks().forEach((t) => t.stop());
streamRef.current = null;
setLive(false);
};

useEffect(() => stop, []);

const startLive = async () => {
setNote("");
try {
const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment"}});
streamRef.current = stream;
const video = videoRef.current;
if (!video) return;
video.srcObject = stream;
await video.play();
setLive(true);
const canvas = document.createElement("canvas");
const tick = () => {
if (video.readyState >= 2 && video.videoWidth > 0) {
const scale = Math.min(1, 900 / video.videoWidth);
canvas.width = Math.round(video.videoWidth * scale);
canvas.height = Math.round(video.videoHeight * scale);
const context = canvas.getContext("2d");
if (context) {
context.drawImage(video, 0, 0, canvas.width, canvas.height);
const found = decodeQrFromImageData(context.getImageData(0, 0, canvas.width, canvas.height));
if (found) { stop(); onCode(found); return;}
}
}
rafRef.current = requestAnimationFrame(tick);
};
rafRef.current = requestAnimationFrame(tick);
} catch {
setNote("カメラを起動できませんでした。写真からの読み取りをお試しください。");
}
};

const onFile = async (file: File | undefined) => {
if (!file) return;
setNote("");
try {
const found = await decodeQrFromFile(file);
if (found) onCode(found);
else setNote("この画像からQRコードを読み取れませんでした。");
} catch { setNote("画像を読み込めませんでした。");}
};

return (
<div className="space-y-2">
{live? (
<div className="space-y-2">
<video ref={videoRef} playsInline muted aria-label="QRコード読み取り用カメラ映像" className="w-full rounded-lg border border-[var(--border)]" />
<button type="button" onClick={stop} className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-medium">カメラを止める</button>
</div>
): (
<video ref={videoRef} playsInline muted className="hidden" aria-hidden="true" />
)}
{!live && (
<div className="flex flex-wrap gap-2">
<button type="button" onClick={() => void startLive()} className="inline-flex items-center gap-2 rounded-lg bg-[var(--accent)] px-3 py-2 text-sm font-semibold text-[var(--on-accent)]">
<IconCamera size={16} /> カメラで読み取る
</button>
<label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-medium">
<IconQr size={16} /> QR画像から読み取る
<input type="file" accept="image/*" aria-label="QRコードの画像を選ぶ" className="sr-only" onChange={(e) => void onFile(e.target.files?.[0])} />
</label>
</div>
)}
{note && <p role="status" className="text-sm text-[var(--dim)]">{note}</p>}
</div>
);
}

export function FollowPanel({ identity, follows, onRegister, onRemove}: {
identity: Identity;
follows: Follow[];
onRegister: (code: string) => Promise<string>;
onRemove: (userId: string) => void;
}) {
const [codeInput, setCodeInput] = useState("");
const [message, setMessage] = useState("");
const [copyMessage, setCopyMessage] = useState("");
const [copied, setCopied] = useState(false);
const [qrUrl, setQrUrl] = useState<string | null>(null);
// Followers (people following me), for follow-back. null while the
// fetch has not succeeded — the section stays hidden until then, and
// a failed fetch leaves it hidden without affecting anything else.
const [followers, setFollowers] = useState<FollowerInfo[] | null>(null);
const [followBackBusy, setFollowBackBusy] = useState<string | null>(null);
const [followBackMessage, setFollowBackMessage] = useState("");
const codeRef = useRef<HTMLParagraphElement>(null);
const myCode = encodeFollowCode(identity.displayName, identity.userId);

useEffect(() => {
let cancelled = false;
fetchFollowers(identity.userId)
.then((list) => { if (!cancelled) setFollowers(list); })
.catch(() => { /* fetchFollowers resolves null on failure; stay hidden */ });
return () => { cancelled = true; };
}, [identity.userId]);

const followBack = async (f: FollowerInfo) => {
setFollowBackBusy(f.userId);
try {
const name = await onRegister(encodeFollowCode(f.displayName, f.userId));
setFollowBackMessage(`「${name}」さんをフォローしました。その人の店が一覧に混ざって表示されます。`);
} catch (e) {
setFollowBackMessage(e instanceof Error? e.message: "フォローできませんでした。");
} finally {
setFollowBackBusy(null);
}
};

useEffect(() => {
let cancelled = false;
QRCode.toDataURL(myCode, { width: 520, margin: 1})
.then((url) => { if (!cancelled) setQrUrl(url);})
.catch(() => { if (!cancelled) setQrUrl(null);});
return () => { cancelled = true;};
}, [myCode]);

const register = async (code: string) => {
try {
// Validate locally first so a bad code gives immediate feedback.
decodeFollowCode(code);
const name = await onRegister(code);
setMessage(`「${name}」さんをフォローしました。その人の店が一覧に混ざって表示されます。`);
setCodeInput("");
} catch (e) {
setMessage(e instanceof Error? e.message: "登録できませんでした。");
}
};

const copyCode = async () => {
const markCopied = () => {
setCopied(true);
setCopyMessage("");
setTimeout(() => setCopied(false), 2000);
};

// The Clipboard API can be denied inside the space's iframe, so fall
// back to the legacy textarea copy path before giving up.
try {
await navigator.clipboard.writeText(myCode);
markCopied();
return;
} catch { /* fall through to the legacy copy below */ }

const textarea = document.createElement("textarea");
textarea.value = myCode;
textarea.readOnly = true;
textarea.style.position = "fixed";
textarea.style.left = "-9999px";
textarea.style.top = "0";
textarea.style.opacity = "0";
document.body.appendChild(textarea);
let legacyCopied = false;
try {
textarea.select();
textarea.setSelectionRange(0, myCode.length);
legacyCopied = document.execCommand("copy");
} catch { legacyCopied = false; }
textarea.remove();
if (legacyCopied) {
markCopied();
return;
}

// Last resort: leave the visible code selected so the user can copy
// the selection as-is.
setCopied(false);
const codeElement = codeRef.current;
if (codeElement) {
const range = document.createRange();
range.selectNodeContents(codeElement);
const selection = window.getSelection();
selection?.removeAllRanges();
selection?.addRange(range);
}
setCopyMessage("コードを選択しました。そのままコピーしてください");
};

return (
<div className="space-y-5">
<section className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
<SectionTitle>自分のフォローコード</SectionTitle>
<div className="mt-2 space-y-3">
<p className="text-sm text-[var(--dim)]">このコードを渡した相手は、あなたの店の記録とお出かけピックアップを、その場で読めるようになります。</p>
{qrUrl && (
<div className="flex justify-center">
<img src={qrUrl} alt="自分のフォローコードのQRコード" className="h-52 w-52 rounded-lg border border-[var(--border)] bg-white p-1" />
</div>
)}
<p ref={codeRef} className="break-all rounded-lg bg-[var(--surface-alt)] p-2 font-mono text-xs leading-relaxed">{myCode}</p>
<button type="button" onClick={() => void copyCode()} className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-medium">
<IconCopy size={15} /> {copied? "コピーしました": "コードをコピー"}
</button>
{copyMessage && <p role="status" className="text-sm text-[var(--dim)]">{copyMessage}</p>}
</div>
</section>

<section className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
<SectionTitle>相手をフォローする</SectionTitle>
<div className="mt-2 space-y-3">
<QrScanner onCode={(code) => void register(code)} />
<div>
<label htmlFor="follow-code-input" className="mb-1 block text-sm font-medium">フォローコードを貼り付け</label>
<textarea
id="follow-code-input"
value={codeInput}
onChange={(e) => setCodeInput(e.target.value)}
rows={3}
placeholder="相手から受け取ったコードをここに貼り付け"
className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-mono text-xs"
/>
</div>
<button type="button" disabled={!codeInput.trim()} onClick={() => void register(codeInput.trim())} className="rounded-lg bg-[var(--accent)] px-4 py-2 font-semibold text-[var(--on-accent)] disabled:opacity-50">
このコードでフォローする
</button>
{message && <p role="status" className="text-sm text-[var(--dim)]">{message}</p>}
</div>
</section>

<section>
<SectionTitle>フォロー中</SectionTitle>
{follows.length === 0? (
<p className="mt-2 flex items-center gap-2 text-sm text-[var(--dim)]"><IconUsers size={16} /> まだフォローしている相手はいません。</p>
): (
<ul className="mt-2 space-y-2">
{follows.map((f) => (
<li key={f.userId} className="flex items-center justify-between gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
<p className="min-w-0 font-medium">{f.name}さん</p>
<button type="button" onClick={() => onRemove(f.userId)} className="shrink-0 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--dim)]">解除する</button>
</li>
))}
</ul>
)}
<p className="mt-3 text-xs leading-relaxed text-[var(--dim)]">
フォロー相手が登録した店は、少し待つと（自動更新で）この画面にも出ます。
</p>
</section>

{followers !== null && (
<section>
<SectionTitle>フォロワー</SectionTitle>
{followers.length === 0? (
<p className="mt-2 flex items-center gap-2 text-sm text-[var(--dim)]"><IconUsers size={16} /> まだフォロワーはいません。</p>
): (
<ul className="mt-2 space-y-2">
{followers.map((f) => {
const following = follows.some((x) => x.userId === f.userId);
return (
<li key={f.userId} className="flex items-center justify-between gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
<p className="min-w-0 font-medium">{f.displayName}さん</p>
{following? (
<span className="shrink-0 rounded-lg bg-[var(--surface-alt)] px-3 py-1.5 text-sm text-[var(--dim)]">フォロー中</span>
): (
<button type="button" disabled={followBackBusy === f.userId} onClick={() => void followBack(f)} className="shrink-0 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50">
フォローする
</button>
)}
</li>
);
})}
</ul>
)}
{followBackMessage && <p role="status" className="mt-2 text-sm text-[var(--dim)]">{followBackMessage}</p>}
</section>
)}
</div>
);
}

// ---------- settings ----------

export interface ImportItem {
name: string;
memo: string;
status: "visited" | "want";
lat: number | null;
lng: number | null;
address: string | null;
}

function parseCsv(text: string): ImportItem[] {
const rows: string[][] = [];
let row: string[] = [];
let cell = "";
let inQuotes = false;
for (let i = 0; i < text.length; i++) {
const ch = text[i]?? "";
if (inQuotes) {
if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++;} else inQuotes = false;}
else cell += ch;
} else if (ch === '"') inQuotes = true;
else if (ch === ",") { row.push(cell); cell = "";}
else if (ch === "\n" || ch === "\r") {
if (ch === "\r" && text[i + 1] === "\n") i++;
row.push(cell); cell = "";
rows.push(row); row = [];
} else cell += ch;
}
if (cell || row.length) { row.push(cell); rows.push(row);}
const nonEmpty = rows.filter((r) => r.some((c) => c.trim()));
if (nonEmpty.length === 0) return [];
const header = (nonEmpty[0]?? []).map((h) => h.trim().toLowerCase());
const titleIdx = header.findIndex((h) => ["title", "name", "タイトル", "名前", "店名"].includes(h));
const items: ImportItem[] = [];
if (titleIdx >= 0) {
const noteIdx = header.findIndex((h) => ["note", "comment", "description", "メモ", "コメント", "感想", "説明", "備考"].includes(h));
for (const r of nonEmpty.slice(1)) {
const name = (r[titleIdx]?? "").trim();
if (!name) continue;
items.push({ name, memo: noteIdx >= 0? (r[noteIdx]?? "").trim(): "", status: "want", lat: null, lng: null, address: null});
}
} else {
for (const r of nonEmpty) {
const name = (r[0]?? "").trim();
if (!name) continue;
items.push({ name, memo: (r[1]?? "").trim(), status: "want", lat: null, lng: null, address: null});
}
}
return items;
}

function parseKml(text: string): ImportItem[] {
const doc = new DOMParser().parseFromString(text, "text/xml");
const items: ImportItem[] = [];
doc.querySelectorAll("Placemark").forEach((pm) => {
const name = pm.querySelector("name")?.textContent?.trim()?? "";
if (!name) return;
const coordText = pm.querySelector("coordinates")?.textContent?.trim().split(/\s+/)[0]?? "";
const [lngRaw, latRaw] = coordText.split(",");
const lng = lngRaw!== undefined? Number(lngRaw): NaN;
const lat = latRaw!== undefined? Number(latRaw): NaN;
const description = pm.querySelector("description")?.textContent?.trim()?? "";
// My Maps descriptions are HTML (often CDATA): keep line breaks from
// <br> and paragraphs, then strip the remaining tags into plain text.
const memo = description
.replace(/<br\s*\/?>/gi, "\n")
.replace(/<\/p>\s*<p[^>]*>/gi, "\n")
.replace(/<[^>]*>/g, "")
.replace(/[ \t]+\n/g, "\n")
.trim()
.slice(0, 500);
items.push({
name,
memo,
status: "want",
lat: Number.isFinite(lat)? lat: null,
lng: Number.isFinite(lng)? lng: null,
address: null,
});
});
return items;
}

export function SettingsPanel({ identity, onRename, onImport}: {
identity: Identity;
onRename: (name: string) => Promise<void>;
onImport: (items: ImportItem[]) => Promise<{ added: number; skipped: number}>;
}) {
const [displayName, setDisplayName] = useState(identity.displayName);
const [profileMessage, setProfileMessage] = useState("");
const [importItems, setImportItems] = useState<ImportItem[] | null>(null);
const [importFileName, setImportFileName] = useState("");
const [importMessage, setImportMessage] = useState("");
const [renaming, setRenaming] = useState(false);
const [importing, setImporting] = useState(false);

const rename = async () => {
if (!displayName.trim()) { setProfileMessage("表示名を入力してください。"); return;}
setRenaming(true);
try {
await onRename(displayName.trim());
setProfileMessage("保存しました。フォローコードにも新しい名前が反映されます。");
} catch (e) { setProfileMessage(e instanceof Error? e.message: "保存できませんでした。");}
setRenaming(false);
};

const doImport = async () => {
if (!importItems) return;
setImporting(true);
try {
const data = await onImport(importItems);
setImportMessage(`${data.added} 件を取り込みました${data.skipped? `（重複 ${data.skipped} 件はスキップ）`: ""}。`);
setImportItems(null);
setImportFileName("");
} catch (e) { setImportMessage(e instanceof Error? e.message: "取り込めませんでした。");}
setImporting(false);
};

const onImportFile = async (file: File | undefined) => {
if (!file) return;
setImportMessage("");
const text = await file.text();
const lower = file.name.toLowerCase();
let items: ImportItem[] = [];
try {
if (lower.endsWith(".kml")) items = parseKml(text);
else if (lower.endsWith(".csv")) items = parseCsv(text);
else { setImportMessage("KML または CSV ファイルを選んでください。"); return;}
} catch { setImportMessage("ファイルを読み取れませんでした。"); return;}
if (items.length === 0) { setImportMessage("取り込める店がファイルに見つかりませんでした。"); return;}
setImportItems(items);
setImportFileName(file.name);
};

return (
<div className="space-y-5">
<section className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
<SectionTitle>自分の情報</SectionTitle>
<div className="mt-3 space-y-3">
<div>
<label htmlFor="profile-name" className="mb-1 block text-sm font-medium">表示名</label>
<input
id="profile-name"
value={displayName}
onChange={(e) => setDisplayName(e.target.value)}
placeholder="例: かず"
maxLength={60}
className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2"
/>
<p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
店のデータと表示名は、このスペースに保存されています。表示名はフォローコードに使われます。
</p>
</div>
<button type="button" disabled={renaming} onClick={() => void rename()} className="rounded-lg bg-[var(--accent)] px-4 py-2 font-semibold text-[var(--on-accent)] disabled:opacity-50">
{renaming? "保存中…": "保存する"}
</button>
{profileMessage && <p role="status" className="text-sm text-[var(--dim)]">{profileMessage}</p>}
</div>
</section>

<section className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
<SectionTitle>店リストの取り込み</SectionTitle>
<p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
Googleマイマップの KML、Google Takeout で書き出した保存リストの CSV を取り込めます。取り込んだ店は自分の「行きたい店」として登録されます。各地点の説明文（KML の説明文、CSV のメモ・Note 列）があれば、そのまま店の感想メモとして取り込みます。
</p>
<div className="mt-3 space-y-3">
<label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-medium">
<IconUpload size={16} /> ファイルを選ぶ（.kml /.csv）
<input type="file" accept=".kml,.csv" aria-label="取り込みファイルを選ぶ" className="sr-only" onChange={(e) => void onImportFile(e.target.files?.[0])} />
</label>
{importItems && (
<div className="space-y-2 rounded-lg bg-[var(--surface-alt)] p-3">
<p className="text-sm">{importFileName}: {importItems.length} 件の店が見つかりました。</p>
{importItems.some((it) => it.memo) && <p className="text-xs text-[var(--dim)]">うち {importItems.filter((it) => it.memo).length} 件には説明文があり、感想メモとして取り込みます。</p>}
<button type="button" disabled={importing} onClick={() => void doImport()} className="rounded-lg bg-[var(--accent)] px-4 py-2 font-semibold text-[var(--on-accent)] disabled:opacity-50">
{importing? "取り込み中…": `${importItems.length} 件を取り込む`}
</button>
</div>
)}
{importMessage && <p role="status" className="text-sm text-[var(--dim)]">{importMessage}</p>}
</div>
</section>

</div>
);
}
