import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { MapViewer } from "@hatch/space-sdk/map";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import QRCode from "qrcode";
import jsQR from "jsqr";
import { api, type ApiResponse } from "./api";
import { directionsUrl, formatScore, FRIEND_PIN_COLOR, GroupedShopCard, groupPinColor, SectionTitle } from "./components";
import type { PickRequest } from "./shopTypes";
import { registrantNames, type ShopGroup } from "./shopGroups";
import { decodeFollowCode, encodeFollowCode, type Follow, type Identity } from "./firebase";
import { IconCamera, IconClock, IconCopy, IconExternal, IconNav, IconQr, IconSparkle, IconStar, IconTrash, IconUpload, IconUser, IconUsers } from "./icons";

const FIELDS = actionFields<typeof Actions>();
type NearbyPlace = ApiResponse<typeof api, "searchNearbyOpen">["places"][number];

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

// ---------- nearby open-now search ----------

function distanceLabel(m: number): string {
return m < 1000? `${m}m`: `${(m / 1000).toFixed(1)}km`;
}

export function NearbyPanel({ onAddWant}: { onAddWant: (place: NearbyPlace) => Promise<void>}) {
const [category, setCategory] = useState<"all" | "restaurant" | "ramen" | "cafe" | "izakaya">("all");
const [radius, setRadius] = useState(800);
const [places, setPlaces] = useState<NearbyPlace[] | null>(null);
const [fetchedAt, setFetchedAt] = useState<string | null>(null);
const [geoError, setGeoError] = useState("");
const [locating, setLocating] = useState(false);
const [addedIds, setAddedIds] = useState<Set<string>>(new Set());

const search = useMutation({
mutationFn: (pos: { lat: number; lng: number}) => api.searchNearbyOpen({ lat: pos.lat, lng: pos.lng, radiusM: radius, category}),
onSuccess: (data) => {
const order = { open: 0, unknown: 1, closed: 2} as const;
setPlaces([...data.places].sort((a, b) => order[a.openState] - order[b.openState] || a.distanceM - b.distanceM));
setFetchedAt(data.fetchedAt);
},
onError: (e) => setGeoError(e instanceof Error? e.message: "検索に失敗しました。"),
});
const searchRef = useRef(search);
searchRef.current = search;

// Watchdog: never sit on 「検索中…」 forever — if the lookup has not
// settled in 45 seconds, stop, explain, and let the button retry.
const searchPending = search.isPending;
useEffect(() => {
if (!searchPending) return;
const timer = setTimeout(() => {
searchRef.current.reset();
setGeoError("検索がタイムアウトしました。時間をおいてもう一度お試しください。");
}, 45000);
return () => clearTimeout(timer);
}, [searchPending]);

const addWant = useMutation({
mutationFn: (place: NearbyPlace) => onAddWant(place),
onSuccess: (_data, place) => setAddedIds((prev) => new Set(prev).add(place.osmRef)),
onError: (e) => setGeoError(e instanceof Error? e.message: "追加できませんでした。"),
});

const runSearch = () => {
setGeoError("");
if (!("geolocation" in navigator)) { setGeoError("この環境では現在地を取得できません。"); return;}
setLocating(true);
// Some webviews never call either geolocation callback; the watchdog
// guarantees the spinner stops with an explanation instead.
let settled = false;
const watchdog = setTimeout(() => {
if (settled) return;
settled = true;
setLocating(false);
setGeoError("位置情報の取得がタイムアウトしました。電波の良い場所でもう一度お試しください。");
}, 12000);
navigator.geolocation.getCurrentPosition(
(pos) => { if (settled) return; settled = true; clearTimeout(watchdog); setLocating(false); search.mutate({ lat: pos.coords.latitude, lng: pos.coords.longitude});},
() => { if (settled) return; settled = true; clearTimeout(watchdog); setLocating(false); setGeoError("現在地を取得できませんでした。位置情報の許可を確認してください。");},
{ timeout: 10000, maximumAge: 60000},
);
};

return (
<div className="space-y-3">
<p className="text-sm leading-relaxed text-[var(--dim)]">
現在地の近くにある店を地図データで探し、営業時間から「今やっているか」を判定します。評価や口コミ件数はデータに無いため表示されません。
</p>
<div className="flex flex-wrap gap-2">
<label className="flex items-center gap-1.5 text-sm">
ジャンル
<select aria-label="ジャンル" value={category} onChange={(e) => setCategory(e.target.value as typeof category)} className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5">
<option value="all">すべて</option>
<option value="restaurant">レストラン</option>
<option value="ramen">ラーメン</option>
<option value="cafe">カフェ・軽食</option>
<option value="izakaya">居酒屋・バー</option>
</select>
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
<button type="button" disabled={locating || search.isPending} onClick={runSearch} className="inline-flex items-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-2.5 font-semibold text-[var(--on-accent)] disabled:opacity-50">
<IconNav size={17} />
{locating? "現在地を取得中…": search.isPending? "検索中…": "現在地で今やってる店を探す"}
</button>
{geoError && <p role="alert" className="text-sm text-[var(--accent)]">{geoError}</p>}
{fetchedAt && <p className="text-xs text-[var(--dim)]">{new Date(fetchedAt).toLocaleString("ja-JP")} 時点の情報です。</p>}
{places!== null && places.length === 0 && <p className="text-sm text-[var(--dim)]">範囲内に店が見つかりませんでした。範囲を広げてお試しください。</p>}
<ul className="space-y-2">
{(places?? []).map((place) => (
<li key={place.osmRef} className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3 shadow-sm">
<div className="flex items-baseline justify-between gap-2">
<span className="font-display text-base font-semibold">{place.name}</span>
<span className="shrink-0 text-xs text-[var(--dim)]">{distanceLabel(place.distanceM)}</span>
</div>
<div className="mt-1 flex flex-wrap items-center gap-2 text-sm">
{place.openState === "open" && <span className="rounded-full bg-[var(--accent-friend)] px-2 py-0.5 text-xs font-semibold text-white">営業中{place.closeTime? `（${place.closeTime}まで）`: ""}</span>}
{place.openState === "closed" && <span className="rounded-full bg-[var(--dim)] px-2 py-0.5 text-xs font-semibold text-white">営業時間外</span>}
{place.openState === "unknown" && <span className="rounded-full border border-[var(--border)] px-2 py-0.5 text-xs">営業状況は不明</span>}
{(place.cuisine?? place.category) && <span className="text-xs text-[var(--dim)]">{place.cuisine?? place.category}</span>}
</div>
{place.openingHours && <p className="mt-1 flex items-center gap-1 text-xs text-[var(--dim)]"><IconClock size={13} /> 営業時間: {place.openingHours}</p>}
{place.address && <p className="mt-0.5 text-xs text-[var(--dim)]">{place.address}</p>}
<div className="mt-2 flex gap-2">
<a href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${place.lat},${place.lng}`)}`} target="_blank" rel="noopener" className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-medium">ルート案内</a>
{addedIds.has(place.osmRef)? (
<span className="rounded-lg bg-[var(--surface-alt)] px-3 py-1.5 text-sm text-[var(--dim)]">行きたい店に追加済み</span>
): (
<button type="button" disabled={addWant.isPending} onClick={() => addWant.mutate(place)} className="rounded-lg border border-[var(--accent-want)] px-3 py-1.5 text-sm font-medium text-[var(--accent-want)] disabled:opacity-50">行きたい店に追加</button>
)}
</div>
</li>
))}
</ul>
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
エリアと条件を伝えると、店の登録と同じAI検索で実在する店を候補に選びます。作成には少し時間がかかります。作ったリストは、共有先に選んだ相手にだけ共有されます（選ばなければ自分だけです）。選んだ期限が過ぎると自動で消えます。残したい店は「行きたいに保存」してください。
</p>
<div className="mt-3 space-y-3">
<div>
<label htmlFor="pick-area" className="mb-1 block text-sm font-medium">エリア</label>
<input id="pick-area" value={area} maxLength={100} onChange={(e) => setArea(e.target.value)} placeholder="例: 越後湯沢周辺" className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2" />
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
const codeRef = useRef<HTMLParagraphElement>(null);
const myCode = encodeFollowCode(identity.displayName, identity.userId);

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
