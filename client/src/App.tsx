import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { SafeAreaTopScrim, setFailureNoticeText } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api } from "./api";
import { APP_VERSION } from "./appInfo";
import { AiRequestList, GroupedShopCard, SectionTitle, Sheet, ShopForm, ShopGroupDetail, type AiRequestInput, type ShopPersist, type ShopSaveData } from "./components";
import { groupShops, type ShopGroup } from "./shopGroups";
import { FollowPanel, MapPanel, NearbyPanel, PicksPanel, SettingsPanel, type ImportItem, type PickBoard, type PickItem } from "./panels";
import {
clearPendingDedicatedKey, clearShopsCache, decodeFollowCode, fetchFollowsFromProfile, fetchStamps, fsAddDoc, fsDeleteDoc, fsGetDoc, fsList, fsSetDoc, isAuthError, loadFollows, loadIdentity, loadPendingDedicatedKey, loadPendingFollows, loadShopsCache,
newId, saveFollows, saveFollowsToProfile, saveIdentity, savePendingDedicatedKey, savePendingFollows, saveShopsCache, type Follow, type Identity, type PendingDedicatedKey, type Plain,
} from "./firebase";
import type { AiShopRequest, FShop, NearbyRequest, NearbyResult, PickRequest, PlaceCandidate } from "./shopTypes";
import { IconChevronDown, IconChevronUp, IconCompass, IconList, IconMap, IconPlus, IconSearch, IconSettings, IconSparkle, IconUsers } from "./icons";

setFailureNoticeText((_error, message) => {
  if (/[\u3040-\u30ff\u4e00-\u9faf]/.test(message)) return message;
  return "処理に失敗しました。時間をおいてもう一度お試しください。";
});

const FIELDS = actionFields<typeof Actions>();

const LIST_PAGE_SIZE = 30;

type Tab = "list" | "map" | "nearby" | "picks" | "follow" | "settings";
type OwnerFilter = "all" | "self" | string;
type StatusFilter = "all" | "visited" | "want";
type SortMode = "new" | "level" | "name";

const TABS: { key: Tab; label: string; Icon: typeof IconList }[] = [
  { key: "list", label: "一覧", Icon: IconList },
  { key: "map", label: "地図", Icon: IconMap },
  { key: "nearby", label: "近くの店", Icon: IconCompass },
  { key: "picks", label: "お出かけ", Icon: IconSparkle },
  { key: "follow", label: "フォロー", Icon: IconUsers },
  { key: "settings", label: "設定", Icon: IconSettings },
];

const shopKey = (s: FShop) => `${s.ownerId}:${s.id}`;

// --- エリア (prefecture) filter helpers ---
// The 47 prefectures in the standard north-to-south order; the area
// select lists only the ones actually present, in this order.
const PREFECTURES = [
  "北海道", "青森県", "岩手県", "宮城県", "秋田県", "山形県", "福島県",
  "茨城県", "栃木県", "群馬県", "埼玉県", "千葉県", "東京都", "神奈川県",
  "新潟県", "富山県", "石川県", "福井県", "山梨県", "長野県", "岐阜県",
  "静岡県", "愛知県", "三重県", "滋賀県", "京都府", "大阪府", "兵庫県",
  "奈良県", "和歌山県", "鳥取県", "島根県", "岡山県", "広島県", "山口県",
  "徳島県", "香川県", "愛媛県", "高知県", "福岡県", "佐賀県", "長崎県",
  "熊本県", "大分県", "宮崎県", "鹿児島県", "沖縄県",
] as const;

// A shop's prefecture is read off the head of its address. Stored
// addresses usually carry a leading "日本、" and/or a postal code
// ("〒NNN-NNNN ") before the prefecture name, so both prefixes are
// stripped (in either order) before matching; an address that does
// not start with one of the 47 prefecture names has no area.
function prefectureOf(address: string | null): string | null {
  if (!address) return null;
  let a = address.trim();
  for (let i = 0; i < 2; i++) {
    const stripped = a.replace(/^日本[、,]\s*/, "").replace(/^〒\s*\d{3}-\d{4}\s*/, "");
    if (stripped === a) break;
    a = stripped;
  }
  for (const p of PREFECTURES) {
    if (a.startsWith(p)) return p;
  }
  return null;
}

// --- おすすめ度順 (level) sorting helpers ---
// Keys, in order: (1) max effective level in the group, (2) sum of
// effective levels in the group, (3) popularity index from the
// representative record, (4) newest createdAt. A single shop is a
// group of one, so the same keys apply with its own values.
function levelOf(s: FShop): number | null {
  return s.userLevel ?? s.aiLevel;
}
function levelForMax(s: FShop): number {
  return levelOf(s) ?? -1;
}
function levelForSum(s: FShop): number {
  return levelOf(s) ?? 0;
}
function googleRatingIndex(rating: number | null): number {
  if (rating === null) return 0;
  if (rating >= 4.5) return 5;
  if (rating >= 4.0) return 4;
  if (rating >= 3.5) return 3;
  if (rating >= 3.0) return 2;
  return 1;
}
function tabelogIndex(score: number | null): number {
  if (score === null) return 0;
  if (score >= 3.7) return 5;
  if (score >= 3.5) return 4;
  if (score >= 3.3) return 3;
  if (score >= 3.1) return 2;
  return 1;
}
function googleReviewCountIndex(count: number | null): number {
  if (count === null) return 0;
  if (count >= 1000) return 5;
  if (count >= 500) return 4;
  if (count >= 200) return 3;
  if (count >= 50) return 2;
  return 1;
}
function popularityIndex(shop: Pick<FShop, "googleRating" | "tabelogScore" | "googleRatingCount">): number {
  return googleRatingIndex(shop.googleRating) + tabelogIndex(shop.tabelogScore) + googleReviewCountIndex(shop.googleRatingCount);
}
function compareShopByLevel(a: FShop, b: FShop): number {
  const maxDiff = levelForMax(b) - levelForMax(a);
  if (maxDiff !== 0) return maxDiff;
  const sumDiff = levelForSum(b) - levelForSum(a);
  if (sumDiff !== 0) return sumDiff;
  const popDiff = popularityIndex(b) - popularityIndex(a);
  if (popDiff !== 0) return popDiff;
  return b.createdAt.localeCompare(a.createdAt);
}
function groupMaxLevel(g: ShopGroup): number {
  return Math.max(...g.shops.map(levelForMax));
}
function groupSumLevel(g: ShopGroup): number {
  return g.shops.reduce((acc, s) => acc + levelForSum(s), 0);
}
function groupLatestCreatedAt(g: ShopGroup): string {
  let latest = g.shops[0]?.createdAt ?? "";
  for (const s of g.shops) {
    if (s.createdAt > latest) latest = s.createdAt;
  }
  return latest;
}
function compareGroupByLevel(a: ShopGroup, b: ShopGroup): number {
  const maxDiff = groupMaxLevel(b) - groupMaxLevel(a);
  if (maxDiff !== 0) return maxDiff;
  const sumDiff = groupSumLevel(b) - groupSumLevel(a);
  if (sumDiff !== 0) return sumDiff;
  const popDiff = popularityIndex(b.representative) - popularityIndex(a.representative);
  if (popDiff !== 0) return popDiff;
  return groupLatestCreatedAt(b).localeCompare(groupLatestCreatedAt(a));
}

// Update-stamp scopes covering everything the startup load reads:
// my shops, my requests, my profile, the shared picks collection and
// every followed friend's shops. The API accepts at most 32 scopes.
function stampScopes(me: Identity, fl: Follow[]): string[] {
  const scopes = [
    `shops:${me.userId}`,
    `requests:${me.userId}`,
    `profile:${me.userId}`,
    "picks",
    ...fl.map((f) => `shops:${f.userId}`),
  ];
  return [...new Set(scopes)].slice(0, 32);
}

function sameIdSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((x) => set.has(x));
}

function str(v: Plain | undefined): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}
function num(v: Plain | undefined): number | null {
  return typeof v === "number" ? v : null;
}
// String array field, or null when the field is absent / not an
// array (used to tell "no sharedWith field" apart from "empty").
function strArray(v: Plain | undefined): string[] | null {
  if (!Array.isArray(v)) return null;
  return v.filter((x): x is string => typeof x === "string");
}

function shopFromDoc(id: string, ownerId: string, ownerName: string | null, data: Record<string, Plain>): FShop {
  return {
    id,
    ownerId,
    ownerName,
    name: str(data.name) ?? "",
    memo: str(data.memo) ?? "",
    status: data.status === "want" ? "want" : "visited",
    aiLevel: num(data.aiLevel),
    aiReason: str(data.aiReason),
    userLevel: num(data.userLevel),
    address: str(data.address),
    lat: num(data.lat),
    lng: num(data.lng),
    category: str(data.category),
    openingHours: str(data.openingHours),
    osmRef: str(data.osmRef),
    photoUrl: str(data.photoUrl),
    createdAt: str(data.createdAt) ?? new Date(0).toISOString(),
    phone: str(data.phone),
    website: str(data.website),
    nearestStation: str(data.nearestStation),
    priceRange: str(data.priceRange),
    regularHoliday: str(data.regularHoliday),
    description: str(data.description),
    googleRating: num(data.googleRating),
    googleRatingCount: num(data.googleRatingCount),
    tabelogScore: num(data.tabelogScore),
    tabelogUrl: str(data.tabelogUrl),
    googlePlaceId: str(data.googlePlaceId),
  };
}

function shopToData(s: Omit<FShop, "id" | "ownerId" | "ownerName">): Record<string, Plain> {
  return {
    name: s.name, memo: s.memo, status: s.status,
    aiLevel: s.aiLevel, aiReason: s.aiReason, userLevel: s.userLevel,
    address: s.address, lat: s.lat, lng: s.lng,
    category: s.category, openingHours: s.openingHours, osmRef: s.osmRef,
    photoUrl: s.photoUrl, createdAt: s.createdAt,
    phone: s.phone, website: s.website,
    nearestStation: s.nearestStation, priceRange: s.priceRange,
    regularHoliday: s.regularHoliday, description: s.description,
    googleRating: s.googleRating, googleRatingCount: s.googleRatingCount,
    tabelogScore: s.tabelogScore, tabelogUrl: s.tabelogUrl,
    googlePlaceId: s.googlePlaceId,
  };
}

// One-time migration for devices that still hold a pre-slug random ID:
// copy that ID's Firestore shops (and profile doc) under the new
// space-derived owner ID so nothing the user recorded is orphaned.
// Copies, never deletes — the old documents stay untouched.
async function migrateIdentityData(oldId: string, newId: string): Promise<void> {
  if (oldId === newId) return;
  try {
    const docs = await fsList(`users/${oldId}/shops`);
    if (docs.length > 0) {
      const existing = await fsList(`users/${newId}/shops`);
      const have = new Set(existing.map((d) => d.id));
      for (const d of docs) {
        if (!have.has(d.id)) await fsSetDoc(`users/${newId}/shops/${d.id}`, d.data);
      }
    }
  } catch { /* best effort: the adopted identity still works without it */ }
  try {
    const prof = await fsGetDoc(`profiles/${oldId}`);
    if (prof && !(await fsGetDoc(`profiles/${newId}`))) {
      await fsSetDoc(`profiles/${newId}`, prof);
    }
  } catch { /* best effort */ }
}

function haversineM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}

function Onboarding({ onDone }: { onDone: (identity: Identity, warning: string, issuedKey: string | null) => void }) {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const trimmed = name.trim();
    if (!trimmed) { setError("表示名を入力してください。"); return; }
    setBusy(true);
    setError("");
    let identity: Identity;
    try {
      // The owner ID is issued by the space itself (its slug + a suffix
      // generated once server-side), so the same ID — and the same data —
      // comes back on any device that opens this space.
      const { host } = await api.registerHost({ displayName: trimmed });
      identity = { userId: host.userId, displayName: host.displayName };
    } catch {
      setError("IDの発行に失敗しました。通信環境を確認して、もう一度お試しください。");
      setBusy(false);
      return;
    }
    // First-time profile registration goes through the record API's
    // register endpoint (via the registerProfile server action), not
    // the old direct profile save: the endpoint creates the profile
    // and issues this user's dedicated API key in one step.
    let reg: { apiKey: string | null; status: "created" | "exists" | "error"; error: string | null };
    try {
      reg = await api.registerProfile({ userId: identity.userId, displayName: identity.displayName });
    } catch {
      setError("登録に失敗しました。通信環境を確認して、もう一度お試しください。");
      setBusy(false);
      return;
    }
    if (reg.status === "created" && reg.apiKey) {
      // New registration: keep the issued key on this device and hand
      // control to the key screen — the app does not open until the
      // space's key has been replaced with this dedicated key.
      savePendingDedicatedKey({ userId: identity.userId, apiKey: reg.apiKey });
      saveIdentity(identity);
      onDone(identity, "", reg.apiKey);
      return;
    }
    if (reg.status === "exists") {
      // Already registered (409): no new key is issued. Hand over to
      // the app, where the startup registration gate (v1.2.22)
      // verifies the profile can actually be read from the server
      // before the main screen opens — if it cannot, the gate shows
      // its reissue screen instead of letting the app open.
      saveIdentity(identity);
      onDone(identity, "", null);
      return;
    }
    setError(reg.error ?? "登録に失敗しました。時間をおいてもう一度お試しください。");
    setBusy(false);
  };

  return (
    <div className="mx-auto w-full max-w-md px-4 pb-16 pt-10">
      <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5">
        <h1 className="font-display text-xl font-semibold">はじめに表示名を登録しましょう</h1>
        <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
          表示名を登録すると、このスペース専用のあなたのIDと、あなた専用のキーが発行されます。IDはスペース側に保存されるので、スマホでもPCでも、このスペースを開けば同じ自分のデータが出ます。この名前は、友達に渡すフォローコードに使われます（あとから「設定」タブで変えられます）。
        </p>
        <div className="mt-4">
          <label htmlFor="onboarding-name" className="mb-1 block text-sm font-medium">表示名</label>
          <input
            {...FIELDS.registerHost.displayName}
            id="onboarding-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例: たろう"
            autoFocus
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5"
          />
        </div>
        {error && <p role="alert" className="mt-2 text-sm text-[var(--accent)]">{error}</p>}
        <button type="button" disabled={busy} onClick={() => void submit()} className="mt-4 w-full rounded-lg bg-[var(--accent)] px-4 py-3 font-semibold text-[var(--on-accent)] disabled:opacity-50">
          {busy ? "登録中…" : "登録して始める"}
        </button>
      </div>
    </div>
  );
}

// Key screen shown after a first-time registration issued a
// dedicated key, and again at every later launch while the key is
// still pending (v1.2.20: it keeps coming back until the swap is
// confirmed — the user carries the key to their Muse, so the key
// must stay reachable until then). Rendered as an overlay over the
// app: the user can close it for the moment, but closing never
// clears the pending key, so it reappears on the next launch and
// can be reopened any time from the settings tab. The user carries
// a ready-to-send message (the key embedded in a full instruction
// sentence) to their Muse, so the message is shown selectable
// with a copy button that copies the whole message; the key itself
// also stays shown large and selectable. The confirm button
// re-probes a data read: success clears the pending key (handled
// by the caller) and the screen disappears for good.
function DedicatedKeyScreen({ pending, onConfirm, onClose, checking, message }: {
  pending: PendingDedicatedKey;
  onConfirm: () => void;
  onClose: () => void;
  checking: boolean;
  message: string;
}) {
  const [copied, setCopied] = useState(false);
  const [copyMessage, setCopyMessage] = useState("");
  const keyRef = useRef<HTMLTextAreaElement | null>(null);
  const messageRef = useRef<HTMLTextAreaElement | null>(null);
  const messageToSend = `飲食店記録スペースのキーを差し替えてください。RECORD_API_KEY を次のキーに差し替えて再構築してください。\n${pending.apiKey}`;
  const copyKey = async () => {
    const markCopied = () => {
      setCopied(true);
      setCopyMessage("");
      setTimeout(() => setCopied(false), 2000);
    };

    // The Clipboard API can be denied inside the space's iframe, so fall
    // back to the legacy textarea copy path before giving up.
    try {
      await navigator.clipboard.writeText(messageToSend);
      markCopied();
      return;
    } catch { /* fall through to the legacy copy below */ }

    const textarea = document.createElement("textarea");
    textarea.value = messageToSend;
    textarea.readOnly = true;
    textarea.style.position = "fixed";
    textarea.style.left = "-9999px";
    textarea.style.top = "0";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    let legacyCopied = false;
    try {
      textarea.select();
      textarea.setSelectionRange(0, messageToSend.length);
      legacyCopied = document.execCommand("copy");
    } catch { legacyCopied = false; }
    textarea.remove();
    if (legacyCopied) {
      markCopied();
      return;
    }

    // Last resort: leave the visible message selected so the user can copy
    // the selection as-is.
    setCopied(false);
    const messageElement = messageRef.current;
    if (messageElement) {
      messageElement.focus();
      messageElement.select();
      messageElement.setSelectionRange(0, messageToSend.length);
    }
    setCopyMessage("文章を選択しました。そのままコピーしてください");
  };
  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-[var(--bg)]" role="dialog" aria-modal="true" aria-label="専用キーのご案内">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <div className="mx-auto w-full max-w-md px-4 pb-16 pt-10">
      <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5">
        <h1 className="font-display text-xl font-semibold">あなた専用のキーが発行されました</h1>
        <p className="mt-3 text-sm leading-relaxed">
          下の文章を Muse にこのまま送ってください。キーだけでは伝わらないので、文章ごと送るのが確実です。
        </p>
        <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
          差し替えが終わるまで、店のデータは読み込めません。この画面は閉じることもできますが、差し替えが確認できるまで、アプリを開くたびに表示されます。差し替えが終わったら、この画面で「差し替えを確認する」を押してください。確認できたら通常の画面に進みます。
        </p>
        <div className="mt-5">
          <label htmlFor="dedicated-key-message" className="mb-1 block text-sm font-medium">Muse に送る文章</label>
          <p className="mb-2 text-sm text-[var(--dim)]">Muse にこのまま送ってください</p>
          <textarea
            id="dedicated-key-message"
            ref={messageRef}
            readOnly
            value={messageToSend}
            rows={6}
            onFocus={(e) => e.target.select()}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface-alt)] px-3 py-3 text-sm leading-relaxed"
          />
        </div>
        <div className="mt-5">
          <label htmlFor="dedicated-key" className="mb-1 block text-sm font-medium">あなた専用のキー</label>
          <textarea
            id="dedicated-key"
            ref={keyRef}
            readOnly
            value={pending.apiKey}
            rows={3}
            onFocus={(e) => e.target.select()}
            className="w-full break-all rounded-lg border border-[var(--border)] bg-[var(--surface-alt)] px-3 py-3 font-mono text-base leading-relaxed"
          />
        </div>
        <button type="button" onClick={() => void copyKey()} className="mt-3 w-full rounded-lg border border-[var(--accent)] px-4 py-3 font-semibold text-[var(--accent)]">
          {copied ? "コピーしました" : "文章をコピーする"}
        </button>
        {copyMessage && <p role="status" className="mt-2 text-sm text-[var(--dim)]">{copyMessage}</p>}
        <div className="mt-6 border-t border-[var(--border)] pt-4">
          <button type="button" disabled={checking} onClick={onConfirm} className="w-full rounded-lg bg-[var(--accent)] px-4 py-3 font-semibold text-[var(--on-accent)] disabled:opacity-50">
            {checking ? "確認中…" : "差し替えを確認する"}
          </button>
          {message && <p role="status" className="mt-2 text-sm leading-relaxed text-[var(--dim)]">{message}</p>}
        </div>
        <p className="mt-4 text-xs leading-relaxed text-[var(--dim)]">
          このキーはあなた専用です。他の人に渡さないでください。この画面は、差し替えが確認できるまで次回起動時にも表示されます。設定タブの「専用キーを表示」からも開けます。
        </p>
        <button type="button" onClick={onClose} className="mt-5 w-full rounded-lg border border-[var(--border)] px-4 py-3 font-medium">
          閉じる（次回起動時にまた表示されます）
        </button>
      </div>
      </div>
    </div>
  );
}

// Startup loading stages, labelled after the loadAll sections (which
// now fetch concurrently, so the label only ever moves forward).
// There is no measurable byte-level progress, so the bar advances by
// stage plus a slow elapsed-time creep, capped below 100% until the
// load actually finishes and this screen unmounts.
const LOAD_STAGES = [
  "準備をしています",
  "あなたの店を読み込んでいます",
  "フォロー中の店を読み込んでいます",
  "登録依頼を確認しています",
  "お出かけ候補を読み込んでいます",
] as const;

function LoadingScreen({ stage }: { stage: number }) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const timer = setInterval(() => setElapsed((Date.now() - start) / 1000), 200);
    return () => clearInterval(timer);
  }, []);
  const stageIndex = Math.min(Math.max(stage, 0), LOAD_STAGES.length - 1);
  const stageLabel = LOAD_STAGES[stageIndex] ?? LOAD_STAGES[0];
  const pct = Math.min(95, Math.round(((stageIndex / LOAD_STAGES.length) + Math.min(0.16, elapsed * 0.008)) * 100));
  const seconds = Math.floor(elapsed);
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-[var(--bg)] px-6" role="status" aria-label="読み込み中">
      <div className="flex w-full max-w-xs flex-col items-center text-center">
        <div aria-hidden="true" className="loading-spinner h-12 w-12 rounded-full border-4 border-[var(--border)] border-t-[var(--accent)]" />
        <p className="mt-6 font-display text-2xl font-semibold">読み込み中</p>
        <p className="mt-2 text-sm text-[var(--dim)]">{stageLabel}…</p>
        <div className="mt-6 h-2.5 w-full overflow-hidden rounded-full bg-[var(--surface-alt)]" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="読み込みの進み具合">
          <div className="loading-bar-fill h-full rounded-full bg-[var(--accent)]" style={{ width: `${pct}%` }} />
        </div>
        <p className="mt-3 text-sm text-[var(--dim)]">
          {pct}% ・ {seconds}秒経過
        </p>
        {seconds >= 10 && (
          <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">読み込みに時間がかかっています。チャット側で、共有APIへのアクセス承認が待っていないか確認してください。</p>
        )}
        {seconds >= 15 && (
          <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">通信環境によっては少し時間がかかります。そのままお待ちください。</p>
        )}
      </div>
    </div>
  );
}

export function App() {
  const [identity, setIdentity] = useState<Identity | null>(() => loadIdentity());
  const [booting, setBooting] = useState(true);
  const [follows, setFollows] = useState<Follow[]>(() => loadFollows());
  // Dedicated-key gate (v1.2.16, reworked v1.2.20): a pending key on
  // this device means a first-time registration issued a key that
  // still has to replace the space's key. While a key is pending,
  // the key screen is shown at every launch as an overlay. The user
  // can close it for the moment, but it comes back on the next
  // launch — and from the settings tab — until a successful data
  // read proves the swap happened, which clears the pending key for
  // good. A key issued in this very session never auto-clears (the
  // user must see it first); devices with no pending key — every
  // existing user — skip all of this.
  const [pendingKey, setPendingKey] = useState<PendingDedicatedKey | null>(() => loadPendingDedicatedKey());
  const pendingJustIssuedRef = useRef(false);
  // Session-only dismissal of the key screen: closing it never
  // clears the pending key, so the screen returns on the next
  // launch (and can be reopened any time from the settings tab).
  const [keyScreenDismissed, setKeyScreenDismissed] = useState(false);
  const [keyChecking, setKeyChecking] = useState(false);
  const [keyMessage, setKeyMessage] = useState("");
  const keyProbeDoneRef = useRef<string | null>(null);
  // Registration gate (v1.2.22): having a name + ID saved in this
  // space (host_profile / local identity) is NOT proof that the
  // server-side registration (profile creation + dedicated-key
  // issue) ever completed — a space whose registration step was
  // skipped used to open the main screen anyway and then fail every
  // operation with an auth error. The gate verifies at startup that
  // the user's own profile can actually be read from the server,
  // and the main (tab) UI is not rendered until it passes:
  // - "checking": verification (or the automatic re-registration
  //   below) is still running; a loading screen is shown.
  // - "ok": the profile was read from the server; the app opens.
  // - "key": re-registration succeeded and issued a dedicated key;
  //   the key screen flow (pending key) governs from here.
  // - "reissue": the server says the profile already exists but its
  //   dedicated key is not on this device and reads fail — only the
  //   distributor can reissue a key, so a dedicated screen says so.
  // - "failed": registration could not be completed at all (e.g.
  //   the registration-only key itself is invalid).
  // - "error": verification itself could not run (network etc.).
  // A launch served from the on-device shops cache still paints
  // instantly (existing users see no extra screen), but the same
  // verification runs in the background: only a definitive
  // unregistered / unauthorized result switches the view to one of
  // the gate screens, while a profile that reads normally — the
  // existing-user case — changes nothing at all.
  const [regGate, setRegGate] = useState<"checking" | "ok" | "key" | "reissue" | "failed" | "error">(() => {
    // A device already holding this identity's shops cache takes
    // the existing-user path from the first paint; the gate check
    // then runs in the background (see the gate effect).
    const id = loadIdentity();
    return id && loadShopsCache(id.userId) ? "ok" : "checking";
  });
  const [regGateError, setRegGateError] = useState("");
  const [regGateBusy, setRegGateBusy] = useState(false);
  const regGateDoneForRef = useRef<string | null>(null);
  // Stale-while-revalidate: when this device holds a shops cache for
  // the locally known identity, the first paint uses it (and counts
  // as loaded, so no full-screen loading screen); loadAll then
  // refreshes in the background and replaces the data. The cache is
  // keyed by userId — loadShopsCache discards a cache written for a
  // different ID.
  const [initialCache] = useState(() => {
    const id = loadIdentity();
    return id ? loadShopsCache(id.userId) : null;
  });
  const [myShops, setMyShops] = useState<FShop[]>(() => initialCache?.myShops ?? []);
  const [aiRequests, setAiRequests] = useState<AiShopRequest[]>(() => initialCache?.aiRequests ?? []);
  const [pickRequests, setPickRequests] = useState<PickRequest[]>(() => initialCache?.pickRequests ?? []);
  // Nearby-search requests (kind:"nearby", v1.2.18) share the
  // ai_requests collection; they are tracked separately because a
  // finished one carries its result shops in the document itself.
  const [nearbyRequests, setNearbyRequests] = useState<NearbyRequest[]>([]);
  const [friendShops, setFriendShops] = useState<FShop[]>(() => initialCache?.friendShops ?? []);
  // Latest friend shops as loadAll last produced them (starting from
  // the cache). A friend whose background refetch fails keeps these
  // records instead of dropping off the screen and out of the cache.
  const friendShopsRef = useRef<FShop[]>(initialCache?.friendShops ?? []);
  const [picks, setPicks] = useState<PickBoard[]>(() => (initialCache?.picks ?? []).filter((p) => new Date(p.expiresAt).getTime() > Date.now()));
  const [loaded, setLoaded] = useState(() => initialCache !== null);
  // Startup stamp validation runs once per identity, as a promise
  // shared across effect re-runs; when it passes, the launch is
  // served from the cache alone and later effect re-runs for the
  // same identity (the boot restore re-sets it) must not fall back
  // into a full load.
  const stampGateRef = useRef<{
    userId: string;
    promise: Promise<{ validated: boolean; startStamps: Record<string, string> | null | undefined; follows: Follow[] }>;
  } | null>(null);
  const cacheValidatedForRef = useRef<string | null>(null);
  // Which userId the shops currently in state belong to. When the
  // identity resolves to a different ID than the one the displayed
  // (possibly cached) shops belong to, the state is re-hydrated from
  // that ID's cache or cleared — another ID's shops are never shown.
  const shopsOwnerRef = useRef<string | null>(initialCache ? (loadIdentity()?.userId ?? null) : null);
  const [loadStage, setLoadStage] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");
  const followsRef = useRef(follows);
  followsRef.current = follows;

  const [tab, setTab] = useState<Tab>("list");
  const [adding, setAdding] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  // The list is primarily the user's own record, so it opens filtered
  // to their own shops; 「全員」/friend options stay one tap away.
  const [ownerFilter, setOwnerFilter] = useState<OwnerFilter>("self");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  // "all" or one prefecture name from PREFECTURES.
  const [areaFilter, setAreaFilter] = useState<string>("all");
  const [sortMode, setSortMode] = useState<SortMode>("level");
  const [keyword, setKeyword] = useState("");
  const [aiQuery, setAiQuery] = useState("");
  const [aiResult, setAiResult] = useState<{ comments: Map<string, string>; note: string } | null>(null);
  const [requestsOpen, setRequestsOpen] = useState(false);
  // List tab staged rendering: all shops stay in memory and grouping
  // still runs over every record (the map keeps one pin per group for
  // all groups); only the list tab's DOM starts with the first
  // LIST_PAGE_SIZE groups and appends more as the user scrolls.
  const [listShown, setListShown] = useState(LIST_PAGE_SIZE);
  const listSentinelRef = useRef<HTMLDivElement | null>(null);

  const allShops = useMemo(() => [...myShops, ...friendShops], [myShops, friendShops]);

  // All four loads are independent (the follow list itself is
  // already known locally), so they run concurrently instead of
  // waiting on each other; each section still lands in state as soon
  // as its own fetch resolves. Only the load-stage label is shared,
  // and it only ever moves forward.
  // startStamps: the update stamps read at the very start of this
  // load (the startup validation passes the ones it already read;
  // undefined means loadAll reads them itself, concurrently with the
  // fetches). They are stored with the refreshed cache so the next
  // launch can validate against them. Null when stamps were unreadable.
  const loadAll = useCallback(async (me: Identity, fl: Follow[], startStamps?: Record<string, string> | null) => {
    const errors: string[] = [];
    const fetched: {
      mine: FShop[] | null;
      friends: FShop[] | null;
      requests: AiShopRequest[] | null;
      pickRequests: PickRequest[] | null;
      nearby: NearbyRequest[] | null;
      picks: PickBoard[] | null;
    } = { mine: null, friends: null, requests: null, pickRequests: null, nearby: null, picks: null };
    const advanceStage = (n: number) => setLoadStage((s) => Math.max(s, n));
    const stampsPromise = startStamps !== undefined
      ? Promise.resolve(startStamps)
      : fetchStamps(stampScopes(me, fl));

    const loadMine = async () => {
      advanceStage(1);
      try {
        const docs = await fsList(`users/${me.userId}/shops`);
        const shops = docs.map((d) => shopFromDoc(d.id, me.userId, null, d.data));
        shops.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        fetched.mine = shops;
        setMyShops(shops);
      } catch (e) {
        errors.push(e instanceof Error ? e.message : "自分の店を読み込めませんでした。");
      }
    };

    const loadFriends = async () => {
      advanceStage(2);
      // Every followed friend's shops are fetched at the same time,
      // not one friend after another.
      const failedIds = new Set<string>();
      const perFriend = await Promise.all(fl.map(async (f) => {
        const mine: FShop[] = [];
        try {
          const docs = await fsList(`users/${f.userId}/shops`);
          // Friends share only their visited shops: a friend's
          // want-to-go records are their private memo and are excluded
          // here at load time, so they never reach the list, detail,
          // same-shop grouping, map, or nearby views.
          for (const d of docs) {
            if (d.data.status === "want") continue;
            mine.push(shopFromDoc(d.id, f.userId, f.name, d.data));
          }
        } catch {
          // A failed refetch must not wipe this friend's shops from
          // the display or the cache: their last known records are
          // retained below, and the cache is left un-overwritten.
          failedIds.add(f.userId);
        }
        return mine;
      }));
      const friendAll = perFriend.flat();
      if (failedIds.size > 0) {
        friendAll.push(...friendShopsRef.current.filter((s) => failedIds.has(s.ownerId)));
      } else {
        fetched.friends = friendAll;
      }
      friendAll.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      friendShopsRef.current = friendAll;
      setFriendShops(friendAll);
    };

    // My shop registration requests — the only way shops are added.
    // The collection is shared, so filter to my own here. When a
    // request flips to done, the shop itself arrives via
    // users/{me}/shops above.
    const loadRequests = async () => {
      advanceStage(3);
      try {
      const docs = await fsList("ai_requests");
      const mineDocs = docs.filter((d) => str(d.data.userId) === me.userId);
      // Pickup requests share the ai_requests collection with
      // kind="pick" (a separate collection is not allowed by the
      // Firestore rules); they are tracked separately from shop
      // registration requests.
      const myPickReqs = mineDocs
        .filter((d) => str(d.data.kind) === "pick")
        .map((d): PickRequest => ({
          id: d.id,
          userId: me.userId,
          displayName: str(d.data.displayName) ?? "",
          area: str(d.data.area) ?? "",
          genre: str(d.data.genre) ?? "all",
          condition: str(d.data.condition) ?? "",
          durationHours: num(d.data.durationHours) ?? 24,
          state: str(d.data.state) ?? "pending",
          resultNote: str(d.data.resultNote),
          pickId: str(d.data.pickId),
          createdAt: str(d.data.createdAt) ?? new Date(0).toISOString(),
          sharedWith: strArray(d.data.sharedWith) ?? [],
        }));
      myPickReqs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      fetched.pickRequests = myPickReqs;
      setPickRequests(myPickReqs);
      // Nearby-search requests (kind:"nearby") also live in
      // ai_requests. A finished one carries its result shops in a
      // results array on the same document; the nearby tab reads
      // them from here (and polls the document directly while a
      // search is running).
      const myNearbyReqs = mineDocs
        .filter((d) => str(d.data.kind) === "nearby")
        .map((d): NearbyRequest => {
          const originLat = num(d.data.lat) ?? 0;
          const originLng = num(d.data.lng) ?? 0;
          const rawResults = Array.isArray(d.data.results) ? d.data.results : null;
          const results: NearbyResult[] | null = rawResults === null ? null : rawResults
            .filter((s): s is { [k: string]: Plain } => typeof s === "object" && s !== null && !Array.isArray(s))
            .flatMap((s): NearbyResult[] => {
              const name = str(s.name);
              const rLat = num(s.lat);
              const rLng = num(s.lng);
              if (!name || rLat === null || rLng === null) return [];
              const openStateRaw = str(s.openState);
              return [{
                name,
                address: str(s.address),
                lat: rLat,
                lng: rLng,
                distanceM: num(s.distanceM) ?? haversineM(originLat, originLng, rLat, rLng),
                category: str(s.category),
                cuisine: str(s.cuisine),
                googleRating: num(s.googleRating),
                googleRatingCount: num(s.googleRatingCount),
                openingHours: str(s.openingHours),
                openState: openStateRaw === "open" || openStateRaw === "closed" ? openStateRaw : "unknown",
                closeTime: str(s.closeTime),
                phone: str(s.phone),
                website: str(s.website),
              }];
            });
          return {
            id: d.id,
            userId: me.userId,
            displayName: str(d.data.displayName) ?? "",
            lat: originLat,
            lng: originLng,
            radiusM: num(d.data.radiusM) ?? 800,
            keyword: str(d.data.keyword),
            state: str(d.data.state) ?? "pending",
            resultNote: str(d.data.resultNote),
            results,
            createdAt: str(d.data.createdAt) ?? new Date(0).toISOString(),
          };
        });
      myNearbyReqs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      fetched.nearby = myNearbyReqs;
      setNearbyRequests(myNearbyReqs);
      const mine = mineDocs
        .filter((d) => str(d.data.kind) !== "pick" && str(d.data.kind) !== "nearby")
        .map((d): AiShopRequest => ({
          id: d.id,
          userId: me.userId,
          displayName: str(d.data.displayName) ?? "",
          name: str(d.data.name) ?? "",
          areaHint: str(d.data.areaHint) ?? "",
          status: d.data.status === "want" ? "want" : "visited",
          memo: str(d.data.memo) ?? "",
          photoUrl: str(d.data.photoUrl),
          lat: num(d.data.lat),
          lng: num(d.data.lng),
          state: str(d.data.state) ?? "pending",
          resultNote: str(d.data.resultNote),
          createdAt: str(d.data.createdAt) ?? new Date(0).toISOString(),
        }));
      mine.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      // Finished (done) requests are deleted on sight (best-effort),
      // like expired pickup boards below, and never enter the list;
      // pending / ambiguous / not_found / error requests stay.
      const visible: AiShopRequest[] = [];
      for (const r of mine) {
        if (r.state === "done") {
          try { await fsDeleteDoc(`ai_requests/${r.id}`); } catch { /* cleanup is best-effort */ }
          continue;
        }
        visible.push(r);
      }
      fetched.requests = visible;
      setAiRequests(visible);
      } catch { /* ai_requests not readable yet (rules): the form reports write errors itself */ }
    };

    // Finished pickup boards: picks/{pickId} written by the chat-side
    // AI processor, with the candidate shops embedded as a shops
    // array. Visible to the owner and the friends named in the
    // board's sharedWith (legacy boards without that field: all of
    // the owner's followers) until expiry;
    // my own expired boards are deleted on sight (best-effort).
    const loadPicks = async () => {
      advanceStage(4);
    const allowed = new Set([me.userId, ...fl.map((f) => f.userId)]);
    const nameOf = (uid: string) => (uid === me.userId ? me.displayName : fl.find((f) => f.userId === uid)?.name ?? "");
    const boards: PickBoard[] = [];
    let picksOk = false;
    try {
      const docs = await fsList("picks");
      picksOk = true;
      for (const d of docs) {
        const ownerId = str(d.data.ownerId) ?? "";
        const expiresAt = str(d.data.expiresAt) ?? "";
        if (!expiresAt || new Date(expiresAt).getTime() <= Date.now()) {
          if (ownerId === me.userId) {
            try { await fsDeleteDoc(`picks/${d.id}`); } catch { /* cleanup is best-effort */ }
          }
          continue;
        }
        if (!allowed.has(ownerId)) continue;
        // Sharing selection: a friend's board is visible only when
        // its sharedWith includes me. Boards without the field
        // (written before sharing selection existed) stay visible to
        // all of the owner's followers, as before. My own boards are
        // always visible to me.
        const sharedWith = strArray(d.data.sharedWith);
        if (ownerId !== me.userId && sharedWith !== null && !sharedWith.includes(me.userId)) continue;
        const rawShops = Array.isArray(d.data.shops) ? d.data.shops : [];
        const items: PickItem[] = rawShops
          .filter((s): s is { [k: string]: Plain } => typeof s === "object" && s !== null && !Array.isArray(s))
          .map((s, i) => ({
            id: `${d.id}-${i}`,
            name: str(s.name) ?? "",
            address: str(s.address),
            lat: num(s.lat) ?? 0,
            lng: num(s.lng) ?? 0,
            googlePlaceId: str(s.googlePlaceId),
            googleRating: num(s.googleRating),
            googleRatingCount: num(s.googleRatingCount),
            tabelogScore: num(s.tabelogScore),
            tabelogUrl: str(s.tabelogUrl),
            nearestStation: str(s.nearestStation),
            priceRange: str(s.priceRange),
            phone: str(s.phone),
            website: str(s.website),
            photoUrl: str(s.photoUrl),
            note: str(s.note),
            openingHours: str(s.openingHours),
          }));
        boards.push({
          id: d.id, ownerId, ownerName: str(d.data.ownerName) ?? nameOf(ownerId),
          area: str(d.data.area) ?? "", genre: str(d.data.genre) ?? "all",
          condition: str(d.data.condition) ?? "",
          createdAt: str(d.data.createdAt) ?? "", expiresAt, items,
          sharedWith,
        });
      }
      } catch { /* picks collection not readable yet (rules) */ }
      boards.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      // Only a successful read replaces the boards (and may enter
      // the cache); a failed one keeps what is already shown.
      if (picksOk) {
        fetched.picks = boards;
        setPicks(boards);
      }
    };

    await Promise.all([loadMine(), loadFriends(), loadRequests(), loadPicks()]);
    // Refresh the on-device cache only when every section actually
    // loaded; a load with any failed section leaves the previous
    // cache — and the cached display built from it — untouched. The
    // stamps stored are the ones read at the start of this load, so
    // a write that landed mid-load still shows up as a stamp change
    // on the next launch and triggers a refetch there.
    const stamps = await stampsPromise;
    if (fetched.mine !== null && fetched.friends !== null && fetched.requests !== null && fetched.pickRequests !== null && fetched.picks !== null) {
      saveShopsCache({
        userId: me.userId,
        myShops: fetched.mine,
        friendShops: fetched.friends,
        aiRequests: fetched.requests,
        pickRequests: fetched.pickRequests,
        picks: fetched.picks,
        stamps,
        followUserIds: fl.map((f) => f.userId),
      });
    }
    // Dedicated-key gate: my own shops loading successfully means
    // the space's current key can read data, i.e. it is no longer
    // the registration-only key and the dedicated-key swap has
    // happened — clear any pending key kept on this device so the
    // key screen stops appearing. A key issued in this very session
    // is exempt (the user must see it first; the key screen's own
    // confirm button can still clear it).
    if (fetched.mine !== null && !pendingJustIssuedRef.current) {
      const pending = loadPendingDedicatedKey();
      if (pending && pending.userId === me.userId) {
        clearPendingDedicatedKey();
        setPendingKey(null);
        setKeyMessage("");
        // Reads work, so the registration gate (v1.2.22) passes too.
        setRegGate("ok");
      }
    }
    setLoaded(true);
    setLoadError(errors[0] ?? "");
  }, []);

  // Registration gate check (v1.2.22): confirm this user's profile
  // exists on the record server and can be read with the space's
  // current key. When the read fails with an auth error — the sign
  // that the space still holds only the registration-only key and
  // the server-side registration never completed — the registration
  // procedure is re-run automatically with the name + ID saved in
  // this space: success issues a dedicated key and hands over to
  // the key screen; "exists" (409) means the profile is registered
  // but its key never reached this device, which only the
  // distributor can fix by reissuing; any other failure means
  // registration cannot complete here. A profile document that is
  // simply missing (readable key, no document) goes through the
  // same registration procedure.
  // background: the launch was served from the shops cache, so the
  // main UI is already on screen. The check still runs, but only a
  // definitive result (auth failure followed by a registration
  // outcome) may switch the view to a gate screen — an inconclusive
  // failure (network etc.) leaves the cached view untouched, and a
  // pending dedicated key keeps its existing in-app overlay flow.
  const runRegistrationGate = useCallback(async (me: Identity, opts?: { background?: boolean }) => {
    const background = opts?.background === true;
    setRegGateBusy(true);
    try {
      const pending = loadPendingDedicatedKey();
      if (pending) {
        if (pending.userId === me.userId) {
          // A dedicated key is already waiting for its swap: the
          // key screen flow governs; the gate stays on "key" until
          // a probe or a successful load proves the swap. In
          // background mode the in-app key overlay already covers
          // this, so the view is left as it is.
          if (!background) setRegGate("key");
          return;
        }
        clearPendingDedicatedKey();
        setPendingKey(null);
      }
      let profileDoc: Record<string, Plain> | null = null;
      let authFailed = false;
      try {
        profileDoc = await fsGetDoc(`profiles/${me.userId}`);
      } catch (e) {
        if (isAuthError(e)) {
          authFailed = true;
        } else {
          if (background) return;
          setRegGateError("登録の確認ができませんでした。通信環境を確認して、もう一度お試しください。");
          setRegGate("error");
          return;
        }
      }
      if (!authFailed && profileDoc) {
        setRegGate("ok");
        return;
      }
      // Not confirmed registered: (re)run the registration procedure
      // with the name and ID saved in this space.
      let reg: { apiKey: string | null; status: "created" | "exists" | "error"; error: string | null };
      try {
        reg = await api.registerProfile({ userId: me.userId, displayName: me.displayName });
      } catch {
        if (background) return;
        setRegGateError("登録に失敗しました。通信環境を確認して、もう一度お試しください。");
        setRegGate("failed");
        return;
      }
      if (reg.status === "created" && reg.apiKey) {
        savePendingDedicatedKey({ userId: me.userId, apiKey: reg.apiKey });
        setPendingKey({ userId: me.userId, apiKey: reg.apiKey });
        setKeyMessage("");
        setKeyScreenDismissed(false);
        setRegGate("key");
        return;
      }
      if (reg.status === "exists") {
        setRegGate("reissue");
        return;
      }
      setRegGateError(reg.error ?? "登録に失敗しました。時間をおいてもう一度お試しください。");
      setRegGate("failed");
    } finally {
      setRegGateBusy(false);
    }
  }, []);

  // Run the gate once per identity, after boot has resolved the
  // identity from the space. Cache-backed launches paint instantly
  // as before and run the same check in the background (see
  // runRegistrationGate's background mode).
  useEffect(() => {
    if (booting || !identity) return;
    if (regGateDoneForRef.current === identity.userId) return;
    regGateDoneForRef.current = identity.userId;
    if (loadShopsCache(identity.userId)) {
      setRegGate("ok");
      void runRegistrationGate(identity, { background: true });
      return;
    }
    void runRegistrationGate(identity);
  }, [booting, identity, runRegistrationGate]);

  // Safety net for the "key" gate state: once no pending key
  // remains (a probe or a background load proved the swap), the
  // gate passes.
  useEffect(() => {
    if (regGate === "key" && !pendingKey) setRegGate("ok");
  }, [regGate, pendingKey]);

  // Boot: the owner identity lives in the space itself (host_profile on
  // the space's server DB), not only on this device. If the space already
  // has an owner, restore it — that is what makes the same person's data
  // appear on phone and PC alike. If the space has no owner yet but this
  // device holds a pre-slug random ID, issue the space-derived ID and
  // migrate the old ID's Firestore data onto it.
  const bootRef = useRef(false);
  useEffect(() => {
    if (bootRef.current) return;
    bootRef.current = true;
    void (async () => {
      const local = loadIdentity();
      try {
        const { host } = await api.getHost({});
        if (host) {
          if (local && local.userId !== host.userId) await migrateIdentityData(local.userId, host.userId);
          const restored: Identity = { userId: host.userId, displayName: host.displayName };
          saveIdentity(restored);
          setIdentity(restored);
        } else if (local) {
          try {
            const { host: created } = await api.registerHost({ displayName: local.displayName });
            await migrateIdentityData(local.userId, created.userId);
            const next: Identity = { userId: created.userId, displayName: created.displayName };
            saveIdentity(next);
            setIdentity(next);
          } catch { /* keep the local identity; retried on the next launch */ }
        }
      } catch { /* space server unreachable: fall back to the local identity */ }
      setBooting(false);
    })();
  }, []);

  useEffect(() => {
    if (!identity) return;
    // The identity resolved to a different ID than the shops on
    // screen belong to (e.g. boot restored the space's owner ID over
    // a device-local one): swap in that ID's cache if there is one,
    // otherwise clear rather than show another ID's shops while the
    // fresh load runs.
    if (shopsOwnerRef.current !== identity.userId) {
      const switching = shopsOwnerRef.current !== null;
      shopsOwnerRef.current = identity.userId;
      const cache = loadShopsCache(identity.userId);
      if (cache) {
        setMyShops(cache.myShops);
        setFriendShops(cache.friendShops);
        friendShopsRef.current = cache.friendShops;
        setAiRequests(cache.aiRequests);
        setPickRequests(cache.pickRequests);
        setPicks(cache.picks.filter((p) => new Date(p.expiresAt).getTime() > Date.now()));
        setLoaded(true);
      } else if (switching) {
        setMyShops([]);
        setFriendShops([]);
        friendShopsRef.current = [];
        setNearbyRequests([]);
        setLoaded(false);
      }
    }
    let cancelled = false;
    if (cacheValidatedForRef.current === identity.userId) {
      // This launch already proved the cache current via stamps;
      // the boot restore re-running this effect must not undo that.
      setLoaded(true);
    } else {
      // Once per identity per launch, as one shared promise: first
      // reconcile the follow list with the server (see inside), then
      // the stamp check — when a cache with stamps exists for exactly
      // the reconciled follow set, read the current stamps (one
      // call). If every scope matches the stamps stored with the
      // cache, nothing has been written since — skip the data load
      // entirely and keep showing the cache. Any mismatch, a missing
      // scope, a changed follow set, or a failed stamps read falls
      // through to the full parallel load, which stores these
      // start-of-load stamps with the new cache. Keeping it as a
      // shared promise per identity means an effect re-run (the boot
      // restore re-sets the identity) awaits the same check instead
      // of restarting or cancelling it. Because follows are saved
      // into the profile document, a follow change on any device
      // bumps the profile stamp, so this check refetches friends'
      // shops on the next launch instead of trusting the cache.
      if (!stampGateRef.current || stampGateRef.current.userId !== identity.userId) {
        const me = identity;
        const promise = (async (): Promise<{ validated: boolean; startStamps: Record<string, string> | null | undefined; follows: Follow[] }> => {
          // Follows live on the server (profile document); the
          // localStorage list this device started with is only a
          // cache. Reconcile before anything else in this launch,
          // in this order:
          // 1. A pending list (a register/remove whose profile save
          //    failed on a previous launch) wins over the server:
          //    it is re-saved to the profile first, and only a
          //    successful save clears the pending marker. If the
          //    re-save fails again, this launch still runs on the
          //    pending list — the server's older list must never
          //    overwrite it.
          // 2. Otherwise a server list is authoritative and is
          //    synced back into localStorage + state.
          // 3. No server list with a local-only list is the
          //    one-time migration — the local list is saved to the
          //    profile first and then used; a failed migration
          //    save marks the list pending so the next launch
          //    retries it via step 1.
          // A failed profile read still runs this launch on the
          // local (or pending) list.
          let synced: Follow[] = followsRef.current;
          const pending = loadPendingFollows();
          if (pending !== null) {
            synced = pending;
            saveFollows(pending);
            followsRef.current = pending;
            setFollows(pending);
            try {
              await saveFollowsToProfile(me.userId, pending);
              savePendingFollows(null);
            } catch { /* still pending: retried on the next launch; this launch uses the pending list */ }
          } else {
            try {
              const serverFollows = await fetchFollowsFromProfile(me.userId);
              if (serverFollows !== null) {
                synced = serverFollows;
                if (JSON.stringify(serverFollows) !== JSON.stringify(followsRef.current)) {
                  saveFollows(serverFollows);
                  followsRef.current = serverFollows;
                  setFollows(serverFollows);
                } else {
                  followsRef.current = serverFollows;
                }
              } else if (followsRef.current.length > 0) {
                try { await saveFollowsToProfile(me.userId, followsRef.current); } catch { savePendingFollows(followsRef.current); }
                synced = followsRef.current;
              }
            } catch { /* profile unreadable: keep the local cache for this launch */ }
          }
          const cache = loadShopsCache(me.userId);
          if (cache?.stamps && cache.followUserIds && sameIdSet(cache.followUserIds, synced.map((f) => f.userId))) {
            const scopes = stampScopes(me, synced);
            const stamps = await fetchStamps(scopes);
            if (stamps && scopes.every((s) => typeof stamps[s] === "string" && stamps[s] === cache.stamps?.[s])) {
              return { validated: true, startStamps: undefined, follows: synced };
            }
            return { validated: false, startStamps: stamps, follows: synced };
          }
          return { validated: false, startStamps: undefined, follows: synced };
        })();
        stampGateRef.current = { userId: identity.userId, promise };
      }
      void stampGateRef.current.promise.then(({ validated, startStamps, follows: syncedFollows }) => {
        if (cancelled) return;
        if (validated) {
          cacheValidatedForRef.current = identity.userId;
          setLoaded(true);
        } else if (cacheValidatedForRef.current !== identity.userId) {
          void loadAll(identity, syncedFollows, startStamps);
        }
      });
    }
    const timer = setInterval(() => { void loadAll(identity, followsRef.current); }, 20000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [identity, loadAll]);

  const refresh = useCallback(() => { if (identity) void loadAll(identity, followsRef.current); }, [identity, loadAll]);

  const writeShop = useCallback(async (shop: FShop) => {
    if (!identity) return;
    await fsSetDoc(`users/${identity.userId}/shops/${shop.id}`, shopToData(shop));
  }, [identity]);

  const judgeShopById = useCallback(async (shopId: string, name: string, memo: string) => {
    if (!identity) return;
    try {
      const result = await api.judgeByText({ name, memo });
      setMyShops((prev) => {
        const current = prev.find((s) => s.id === shopId);
        if (current) void writeShop({ ...current, aiLevel: result.level, aiReason: result.reason }).then(refresh);
        return prev;
      });
    } catch { /* judging is best-effort after create */ }
  }, [identity, writeShop, refresh]);

  const persist: ShopPersist = useMemo(() => ({
    saveShop: async (data: ShopSaveData, shop: FShop) => {
      await writeShop({ ...shop, name: data.name, memo: data.memo, status: data.status, photoUrl: data.photoUrl, userLevel: data.userLevel });
      refresh();
    },
    saveAi: async (shop: FShop, level: number, reason: string) => {
      await writeShop({ ...shop, aiLevel: level, aiReason: reason });
      refresh();
    },
    applyPlace: async (shop: FShop, candidate: PlaceCandidate) => {
      await writeShop({ ...shop, address: candidate.address, lat: candidate.lat, lng: candidate.lng, category: candidate.category, osmRef: candidate.osmRef });
      refresh();
    },
    clearPlace: async (shop: FShop) => {
      await writeShop({ ...shop, address: null, lat: null, lng: null, category: null, osmRef: null });
      refresh();
    },
    remove: async (shop: FShop) => {
      if (!identity) return;
      await fsDeleteDoc(`users/${identity.userId}/shops/${shop.id}`);
      setSelectedKey(null);
      refresh();
    },
  }), [identity, writeShop, refresh]);

  const addShop = useCallback(async (data: ShopSaveData) => {
    if (!identity) throw new Error("表示名の登録が必要です。");
    const id = newId();
    const shop: FShop = {
      id, ownerId: identity.userId, ownerName: null,
      name: data.name, memo: data.memo, status: data.status,
      aiLevel: null, aiReason: null, userLevel: null,
      address: data.place?.address ?? null, lat: data.place?.lat ?? null, lng: data.place?.lng ?? null,
      category: data.place?.category ?? null, openingHours: data.place?.openingHours ?? null, osmRef: data.place?.osmRef ?? null,
      photoUrl: data.photoUrl, createdAt: new Date().toISOString(),
      phone: null, website: null, nearestStation: null, priceRange: null, regularHoliday: null, description: null, googleRating: null, googleRatingCount: null, tabelogScore: null, tabelogUrl: null, googlePlaceId: null,
    };
    await writeShop(shop);
    refresh();
    if (data.memo.trim()) void judgeShopById(id, data.name, data.memo);
  }, [identity, writeShop, refresh, judgeShopById]);

  const submitAiRequest = useCallback(async (input: AiRequestInput) => {
    if (!identity) throw new Error("表示名の登録が必要です。");
    await fsAddDoc("ai_requests", {
      userId: identity.userId,
      displayName: identity.displayName,
      name: input.name,
      areaHint: input.areaHint,
      status: input.status,
      memo: input.memo,
      photoUrl: input.photoUrl,
      lat: input.lat,
      lng: input.lng,
      state: "pending",
      createdAt: new Date().toISOString(),
    });
    refresh();
  }, [identity, refresh]);

  // Deleting a request-history entry removes only the ai_requests
  // document; it never touches the shop the request produced (and a
  // shop deleted earlier does not remove its history on its own —
  // the user clears leftover history here).
  const deleteAiRequest = useCallback(async (request: AiShopRequest) => {
    await fsDeleteDoc(`ai_requests/${request.id}`);
    setAiRequests((prev) => prev.filter((r) => r.id !== request.id));
    refresh();
  }, [refresh]);

  const myShopNames = useMemo(() => myShops.map((s) => s.name), [myShops]);

  // Keys of shops I already have, for the pickup board's
  // "行きたいに保存済み" state: Google place ids plus name keys.
  const savedPickKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const s of myShops) {
      if (s.googlePlaceId) keys.add(s.googlePlaceId);
      keys.add(`name:${s.name}`);
    }
    return keys;
  }, [myShops]);

  // Pickup creation is a request, exactly like shop registration:
  // the space only writes a kind="pick" document into ai_requests
  // (that collection is the one the Firestore rules allow) and the
  // user's Muse does the actual place search from the chat side,
  // writes the finished board into picks/, and flips the state.
  const submitPickRequest = useCallback(async (input: { area: string; genre: string; condition: string; durationHours: number; sharedWith: string[] }) => {
    if (!identity) throw new Error("表示名の登録が必要です。");
    await fsAddDoc("ai_requests", {
      userId: identity.userId,
      displayName: identity.displayName,
      kind: "pick",
      area: input.area,
      genre: input.genre,
      condition: input.condition,
      durationHours: input.durationHours,
      state: "pending",
      createdAt: new Date().toISOString(),
      resultNote: null,
      pickId: null,
      // Who the finished board is shared with (followed friends'
      // userIds; empty = owner only). The chat-side processor copies
      // this onto the picks/{pickId} board it writes.
      sharedWith: input.sharedWith,
    });
    refresh();
  }, [identity, refresh]);

  // Nearby search is a request too (v1.2.18): the space only writes
  // a kind="nearby" document into ai_requests with the current
  // position and radius, and the user's Muse finds real
  // shops around the point and writes the results back into the
  // same document. Since v1.2.21 the request also carries the
  // user's free-text keyword when they typed one (e.g. ラーメン,
  // 人気の蕎麦屋); a blank keyword is omitted from the document
  // entirely, which keeps the plain nearest-first search. Returns
  // the new request's id so the panel can poll that document
  // directly.
  const submitNearbyRequest = useCallback(async (input: { lat: number; lng: number; radiusM: number; keyword: string }): Promise<string> => {
    if (!identity) throw new Error("表示名の登録が必要です。");
    const keyword = input.keyword.trim();
    const id = await fsAddDoc("ai_requests", {
      userId: identity.userId,
      displayName: identity.displayName,
      kind: "nearby",
      lat: input.lat,
      lng: input.lng,
      radiusM: input.radiusM,
      ...(keyword !== "" ? { keyword } : {}),
      state: "pending",
      createdAt: new Date().toISOString(),
    });
    refresh();
    return id;
  }, [identity, refresh]);

  // Save one nearby-search result into my own shop list as a
  // want-to-go shop, carrying over the facts the AI processor
  // attached to it (ratings, phone, website, opening hours).
  const addNearbyWant = useCallback(async (result: NearbyResult) => {
    if (!identity) throw new Error("表示名の登録が必要です。");
    const shop: FShop = {
      id: newId(), ownerId: identity.userId, ownerName: null,
      name: result.name, memo: "", status: "want",
      aiLevel: null, aiReason: null, userLevel: null,
      address: result.address, lat: result.lat, lng: result.lng,
      category: result.cuisine ?? result.category, openingHours: result.openingHours, osmRef: null,
      photoUrl: null, createdAt: new Date().toISOString(),
      phone: result.phone, website: result.website,
      nearestStation: null, priceRange: null, regularHoliday: null, description: null,
      googleRating: result.googleRating, googleRatingCount: result.googleRatingCount,
      tabelogScore: null, tabelogUrl: null, googlePlaceId: null,
    };
    await writeShop(shop);
    refresh();
  }, [identity, writeShop, refresh]);

  // Change who one of my finished boards is shared with. fsSetDoc
  // patches only the given fields, so the rest of the board document
  // (shops, expiry, …) is left untouched.
  const updatePickSharedWith = useCallback(async (pick: PickBoard, sharedWith: string[]) => {
    await fsSetDoc(`picks/${pick.id}`, { sharedWith });
    refresh();
  }, [refresh]);

  const deletePickRequest = useCallback(async (request: PickRequest) => {
    await fsDeleteDoc(`ai_requests/${request.id}`);
    setPickRequests((prev) => prev.filter((r) => r.id !== request.id));
    refresh();
  }, [refresh]);

  const deletePick = useCallback(async (pick: PickBoard) => {
    await fsDeleteDoc(`picks/${pick.id}`);
    refresh();
  }, [refresh]);

  // Save a pickup candidate into my own shop list as a want-to-go
  // shop, carrying over everything the AI processor attached to it
  // (ratings, place id, photo, contact facts).
  const savePickItemAsWant = useCallback(async (item: PickItem) => {
    if (!identity) throw new Error("表示名の登録が必要です。");
    const shop: FShop = {
      id: newId(), ownerId: identity.userId, ownerName: null,
      name: item.name, memo: "", status: "want",
      aiLevel: null, aiReason: null, userLevel: null,
      address: item.address, lat: item.lat, lng: item.lng,
      category: null, openingHours: item.openingHours, osmRef: null,
      photoUrl: item.photoUrl, createdAt: new Date().toISOString(),
      phone: item.phone, website: item.website,
      nearestStation: item.nearestStation, priceRange: item.priceRange,
      regularHoliday: null, description: item.note,
      googleRating: item.googleRating, googleRatingCount: item.googleRatingCount,
      tabelogScore: item.tabelogScore, tabelogUrl: item.tabelogUrl,
      googlePlaceId: item.googlePlaceId,
    };
    await writeShop(shop);
    refresh();
  }, [identity, writeShop, refresh]);

  const registerFollow = useCallback(async (code: string): Promise<string> => {
    const payload = decodeFollowCode(code);
    if (identity && payload.userId === identity.userId) throw new Error("自分のコードはフォロー登録できません。");
    if (followsRef.current.some((f) => f.userId === payload.userId)) throw new Error(`「${payload.name}」さんはすでにフォロー済みです。`);
    const next = [...followsRef.current, { name: payload.name, userId: payload.userId, code }];
    // localStorage is updated first and unconditionally: it is the
    // offline cache. If the profile save below fails, the new list
    // is also marked pending, so the next launch re-saves it before
    // the server's older list can overwrite it.
    setFollows(next);
    followsRef.current = next;
    saveFollows(next);
    if (identity) {
      try { await saveFollowsToProfile(identity.userId, next); savePendingFollows(null); } catch { savePendingFollows(next); }
    } else {
      savePendingFollows(next);
    }
    // The follow set changed inside the app: the cache (and any
    // stamp validation based on the old set) is discarded and the
    // normal full load takes over, refetching friends' shops for
    // the new set. The profile save above also bumped the profile
    // stamp, so the next launch's stamp check agrees.
    clearShopsCache();
    stampGateRef.current = null;
    cacheValidatedForRef.current = null;
    if (identity) void loadAll(identity, next);
    return payload.name;
  }, [identity, loadAll]);

  const removeFollow = useCallback((userId: string) => {
    const next = followsRef.current.filter((f) => f.userId !== userId);
    // Same dual save as registering: localStorage first (always),
    // then the profile document. A failed profile save marks the
    // new list pending so the next launch re-saves it instead of
    // letting the server's older list overwrite the removal.
    setFollows(next);
    followsRef.current = next;
    saveFollows(next);
    if (identity) {
      void saveFollowsToProfile(identity.userId, next).then(() => savePendingFollows(null)).catch(() => savePendingFollows(next));
    } else {
      savePendingFollows(next);
    }
    // Same as registering a follow: discard the cache and reload
    // normally with the new follow set.
    clearShopsCache();
    stampGateRef.current = null;
    cacheValidatedForRef.current = null;
    if (identity) void loadAll(identity, next);
  }, [identity, loadAll]);

  const rename = useCallback(async (name: string) => {
    if (!identity) return;
    await fsSetDoc(`profiles/${identity.userId}`, { displayName: name, createdAt: new Date().toISOString() });
    // Keep the space-side owner record in sync so other devices restore
    // the new name too (claimHost updates the name when the ID matches).
    try { await api.claimHost({ userId: identity.userId, displayName: name }); } catch { /* best effort */ }
    const next = { ...identity, displayName: name };
    saveIdentity(next);
    setIdentity(next);
  }, [identity]);

  const importShops = useCallback(async (items: ImportItem[]): Promise<{ added: number; skipped: number }> => {
    if (!identity) throw new Error("表示名の登録が必要です。");
    let added = 0;
    let skipped = 0;
    const seen = [...myShops];
    for (const item of items) {
      const dup = seen.some((r) => {
        if (r.name !== item.name) return false;
        if (item.lat !== null && item.lng !== null && r.lat !== null && r.lng !== null) return haversineM(item.lat, item.lng, r.lat, r.lng) < 100;
        return item.lat === null && r.lat === null;
      });
      if (dup) { skipped++; continue; }
      const shop: FShop = {
        id: newId(), ownerId: identity.userId, ownerName: null,
        name: item.name, memo: item.memo, status: item.status,
        aiLevel: null, aiReason: null, userLevel: null, address: item.address, lat: item.lat, lng: item.lng,
        category: null, openingHours: null, osmRef: null, photoUrl: null,
        createdAt: new Date().toISOString(),
        phone: null, website: null, nearestStation: null, priceRange: null, regularHoliday: null, description: null, googleRating: null, googleRatingCount: null, tabelogScore: null, tabelogUrl: null, googlePlaceId: null,
      };
      await writeShop(shop);
      seen.push(shop);
      added++;
    }
    refresh();
    return { added, skipped };
  }, [identity, myShops, writeShop, refresh]);

  const aiSearch = useMutation({
    mutationFn: (query: string) => api.aiSearchOver({
      query,
      shops: allShops.map((s) => ({
        id: shopKey(s), name: s.name, memo: s.memo, status: s.status,
        ownerName: s.ownerName, aiLevel: s.userLevel ?? s.aiLevel, category: s.category, address: s.address,
        createdAt: s.createdAt,
      })),
    }),
    onSuccess: (result) => {
      setAiResult({ comments: new Map(result.results.map((r) => [r.shopId, r.comment])), note: result.note });
    },
    onError: (e) => setAiResult({ comments: new Map(), note: e instanceof Error ? e.message : "検索できませんでした。" }),
  });

  const friendNames = useMemo(() => [...new Set(friendShops.map((s) => s.ownerName).filter((n): n is string => n !== null))], [friendShops]);

  // Area select options: the prefectures actually present among the
  // shops in the current registrant scope (own shops plus the
  // followed friends the registrant filter targets), in standard
  // prefecture order. Shops whose address yields no prefecture are
  // not an option — they only appear under すべて.
  const areaOptions = useMemo(() => {
    let pool = allShops;
    if (ownerFilter === "self") pool = pool.filter((s) => s.ownerName === null);
    else if (ownerFilter !== "all") pool = pool.filter((s) => s.ownerName === ownerFilter);
    const present = new Set<string>();
    for (const s of pool) {
      const p = prefectureOf(s.address);
      if (p) present.add(p);
    }
    return PREFECTURES.filter((p) => present.has(p));
  }, [allShops, ownerFilter]);

  // If the selected prefecture leaves the option pool (e.g. the
  // registrant filter changed), fall back to すべて instead of
  // filtering the list down to nothing behind a stale selection.
  useEffect(() => {
    if (areaFilter !== "all" && !areaOptions.includes(areaFilter as (typeof PREFECTURES)[number])) {
      setAreaFilter("all");
    }
  }, [areaFilter, areaOptions]);

  const visibleShops = useMemo(() => {
    let list = allShops;
    if (aiResult) {
      list = list.filter((s) => aiResult.comments.has(shopKey(s)));
      const order = [...aiResult.comments.keys()];
      return [...list].sort((a, b) => order.indexOf(shopKey(a)) - order.indexOf(shopKey(b)));
    }
    if (ownerFilter === "self") list = list.filter((s) => s.ownerName === null);
    else if (ownerFilter !== "all") list = list.filter((s) => s.ownerName === ownerFilter);
    if (statusFilter !== "all") list = list.filter((s) => s.status === statusFilter);
    const kw = keyword.trim().toLowerCase();
    if (kw) list = list.filter((s) => s.name.toLowerCase().includes(kw) || s.memo.toLowerCase().includes(kw));
    const sorted = [...list];
    if (sortMode === "level") sorted.sort(compareShopByLevel);
    else if (sortMode === "name") sorted.sort((a, b) => a.name.localeCompare(b.name, "ja"));
    return sorted;
  }, [allShops, aiResult, ownerFilter, statusFilter, keyword, sortMode]);

  // Display-only grouping: the same real-world shop registered by
  // several people becomes one card / one pin. Grouping runs after
  // the owner/status/keyword filters, so a filtered view groups only
  // the records that pass the filter; the underlying Firestore
  // documents are never merged or rewritten.
  const visibleGroups = useMemo(() => {
    let groups = groupShops(visibleShops);
    // Area filter runs on groups, not records: a group is shown when
    // any of its records sits in the selected prefecture, and the
    // group keeps every record (each person's memo/status stays
    // visible, as in the unfiltered view). Shops with no resolvable
    // prefecture only pass under すべて.
    if (!aiResult && areaFilter !== "all") {
      groups = groups.filter((g) => g.shops.some((s) => prefectureOf(s.address) === areaFilter));
    }
    if (aiResult) {
      const order = [...aiResult.comments.keys()];
      const rank = (g: ShopGroup) => Math.min(...g.shops.map((s) => {
        const i = order.indexOf(shopKey(s));
        return i === -1 ? Number.MAX_SAFE_INTEGER : i;
      }));
      return [...groups].sort((a, b) => rank(a) - rank(b));
    }
    if (sortMode === "level") {
      return [...groups].sort(compareGroupByLevel);
    }
    if (sortMode === "name") {
      return [...groups].sort((a, b) => a.representative.name.localeCompare(b.representative.name, "ja"));
    }
    return groups;
  }, [visibleShops, aiResult, sortMode, areaFilter]);

  const allGroups = useMemo(() => groupShops(allShops), [allShops]);

  // Any change to the search / filter / sort conditions restarts the
  // staged list rendering from the first page.
  useEffect(() => {
    setListShown(LIST_PAGE_SIZE);
  }, [keyword, ownerFilter, statusFilter, sortMode, aiResult, areaFilter]);

  // Append the next page of groups when the list's end approaches the
  // viewport. The sentinel only exists while more groups remain, and
  // the effect re-runs when the tab or the remaining count changes.
  const listHasMore = tab === "list" && visibleGroups.length > listShown;
  useEffect(() => {
    if (!listHasMore) return;
    const el = listSentinelRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setListShown((n) => n + LIST_PAGE_SIZE);
      }
    }, { rootMargin: "600px 0px" });
    observer.observe(el);
    return () => observer.disconnect();
  }, [listHasMore, listShown]);

  // selectedKey holds a group key. The list tab resolves it against
  // the filtered groups, the map tab against every group.
  const selectedListGroup = selectedKey === null ? null
    : visibleGroups.find((g) => g.key === selectedKey) ?? allGroups.find((g) => g.key === selectedKey) ?? null;
  const selectedMapGroup = selectedKey === null ? null
    : allGroups.find((g) => g.key === selectedKey) ?? null;

  // Probe for the dedicated-key gate: one real data read decides
  // whether the space's key already works. Success means the swap
  // happened — clear the pending key and open the app. An auth error
  // means it has not happened yet — keep the key screen. Any other
  // failure is inconclusive and also keeps the screen (with a note
  // when the user asked for the check manually).
  const probeKeySwap = useCallback(async (manual: boolean) => {
    if (!identity || !pendingKey) return;
    if (pendingKey.userId !== identity.userId) {
      clearPendingDedicatedKey();
      setPendingKey(null);
      return;
    }
    setKeyChecking(true);
    if (manual) setKeyMessage("");
    try {
      await fsGetDoc(`profiles/${identity.userId}`);
      clearPendingDedicatedKey();
      setPendingKey(null);
      setKeyMessage("");
      pendingJustIssuedRef.current = false;
      // The profile read just succeeded, so the registration gate
      // (v1.2.22) passes as well.
      setRegGate("ok");
      void loadAll(identity, followsRef.current);
    } catch (e) {
      if (manual || isAuthError(e)) {
        setKeyMessage(isAuthError(e)
          ? "まだ読み込めませんでした。キーの差し替えが終わってから、もう一度確認してください。"
          : "確認できませんでした。通信環境を確認して、もう一度お試しください。");
      }
    } finally {
      setKeyChecking(false);
    }
  }, [identity, pendingKey, loadAll]);

  // On a later launch (not the session that just issued the key),
  // probe once automatically after boot: if reads already work, the
  // gate clears itself and the user lands in the normal app.
  useEffect(() => {
    if (booting || !identity || !pendingKey) return;
    if (pendingJustIssuedRef.current) return;
    if (pendingKey.userId !== identity.userId) {
      clearPendingDedicatedKey();
      setPendingKey(null);
      return;
    }
    if (keyProbeDoneRef.current === identity.userId) return;
    keyProbeDoneRef.current = identity.userId;
    void probeKeySwap(false);
  }, [booting, identity, pendingKey, probeKeySwap]);

  // While booting, a device that already has an identity and a shops
  // cache goes straight to the cached view (the boot restore and the
  // background refresh catch up behind it); only a cold start with
  // nothing to show gets the full-screen loading screen.
  if (booting && !(identity && loaded)) {
    return (
      <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <LoadingScreen stage={0} />
      </div>
    );
  }

  if (!identity) {
    return (
      <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <Onboarding onDone={(id, warning, issuedKey) => {
          if (issuedKey) {
            // Just issued in this session: show the key screen and do
            // not let the automatic launch probe clear it before the
            // user has had the chance to copy the key.
            pendingJustIssuedRef.current = true;
            setKeyMessage("");
            setKeyScreenDismissed(false);
            setPendingKey({ userId: id.userId, apiKey: issuedKey });
          }
          setIdentity(id);
          if (warning) setNotice(warning);
        }} />
      </div>
    );
  }

  // Registration gate (v1.2.22): until the server-side registration
  // is confirmed, the main (tab) UI is never rendered — one of these
  // dedicated screens shows instead. This is what stops the
  // "main screen opens but every operation is unauthorized" state.
  if (regGate !== "ok") {
    const retryGate = () => { void runRegistrationGate(identity); };
    return (
      <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        {regGate === "checking" && <LoadingScreen stage={0} />}
        {regGate === "key" && (
          <div className="mx-auto w-full max-w-md px-4 pb-16 pt-10">
            <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5">
              <h1 className="font-display text-xl font-semibold">キーの差し替えが完了していません</h1>
              <p className="mt-3 text-sm leading-relaxed">
                登録は完了し、あなた専用のキーが発行されています。キーを Muse に渡して差し替えが終わるまでは、アプリを開けません。
              </p>
              <button type="button" onClick={() => setKeyScreenDismissed(false)} className="mt-5 w-full rounded-lg bg-[var(--accent)] px-4 py-3 font-semibold text-[var(--on-accent)]">
                専用キーを表示
              </button>
              <button type="button" disabled={keyChecking} onClick={() => void probeKeySwap(true)} className="mt-3 w-full rounded-lg border border-[var(--border)] px-4 py-3 font-medium disabled:opacity-50">
                {keyChecking ? "確認中…" : "差し替えを確認する"}
              </button>
              {keyMessage && <p role="status" className="mt-2 text-sm leading-relaxed text-[var(--dim)]">{keyMessage}</p>}
            </div>
          </div>
        )}
        {regGate === "reissue" && (
          <div className="mx-auto w-full max-w-md px-4 pb-16 pt-10">
            <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5">
              <h1 className="font-display text-xl font-semibold">登録は済んでいますが、キーの差し替えが完了していません</h1>
              <p className="mt-3 text-sm leading-relaxed">
                あなたの登録はサーバー側で確認できましたが、この端末には専用キーが無く、キーの差し替えも完了していません。この状態ではアプリを開けません。配布元に再発行を依頼してください。
              </p>
              <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
                再発行されたキーへの差し替えが終わったら、下のボタンで確認してください。
              </p>
              <button type="button" disabled={regGateBusy} onClick={retryGate} className="mt-5 w-full rounded-lg bg-[var(--accent)] px-4 py-3 font-semibold text-[var(--on-accent)] disabled:opacity-50">
                {regGateBusy ? "確認中…" : "もう一度確認する"}
              </button>
            </div>
          </div>
        )}
        {(regGate === "failed" || regGate === "error") && (
          <div className="mx-auto w-full max-w-md px-4 pb-16 pt-10">
            <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5">
              <h1 className="font-display text-xl font-semibold">{regGate === "error" ? "登録の確認ができませんでした" : "登録が完了していません"}</h1>
              <p className="mt-3 text-sm leading-relaxed">
                サーバー側の登録が確認できないため、アプリを開けません。登録が完了していない状態でメイン画面を開くと、すべての操作が権限エラーになってしまいます。
              </p>
              {regGateError && <p role="alert" className="mt-2 text-sm text-[var(--accent)]">{regGateError}</p>}
              <button type="button" disabled={regGateBusy} onClick={retryGate} className="mt-5 w-full rounded-lg bg-[var(--accent)] px-4 py-3 font-semibold text-[var(--on-accent)] disabled:opacity-50">
                {regGateBusy ? "処理中…" : regGate === "error" ? "もう一度確認する" : "登録をやり直す"}
              </button>
            </div>
          </div>
        )}
        {pendingKey && pendingKey.userId === identity.userId && !keyScreenDismissed && (
          <DedicatedKeyScreen
            pending={pendingKey}
            onConfirm={() => void probeKeySwap(true)}
            onClose={() => setKeyScreenDismissed(true)}
            checking={keyChecking}
            message={keyMessage}
          />
        )}
      </div>
    );
  }

  const openGroup = (group: ShopGroup) => {
    setSelectedKey(group.key);
    if (tab !== "list" && tab !== "map") setTab("list");
  };

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-2xl px-4 pb-40 pt-5">
        {!loaded && <LoadingScreen stage={loadStage} />}
        {notice && <p role="status" className="mb-3 rounded-lg bg-[var(--surface-alt)] p-3 text-sm leading-relaxed">{notice}</p>}
        {loadError && (
          <div className="mb-3 rounded-lg border border-[var(--accent)] bg-[var(--surface)] p-3">
            <p className="text-sm text-[var(--accent)]">{loadError}</p>
            {!(pendingKey && pendingKey.userId === identity.userId) && isAuthError(loadError) && (
              <p className="mt-2 text-sm leading-relaxed">キーの差し替えが未完了の可能性があります。配布元に再発行を依頼してください。</p>
            )}
            <button type="button" onClick={refresh} className="mt-2 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-medium">もう一度読み込む</button>
          </div>
        )}

        {loaded && tab === "list" && (
          <div className="space-y-3">
            {aiRequests.length > 0 && (() => {
              const pendingCount = aiRequests.filter((r) => r.state !== "done" && r.state !== "not_found" && r.state !== "ambiguous" && r.state !== "error").length;
              const ambiguousCount = aiRequests.filter((r) => r.state === "ambiguous").length;
              const needsAttention = pendingCount > 0 || ambiguousCount > 0;
              const summaryParts: string[] = [];
              if (pendingCount > 0) summaryParts.push(`処理待ち${pendingCount}件`);
              if (ambiguousCount > 0) summaryParts.push(`確認が必要${ambiguousCount}件`);
              const otherCount = aiRequests.length - pendingCount - ambiguousCount;
              if (otherCount > 0) summaryParts.push(`その他${otherCount}件`);
              if (summaryParts.length === 0) summaryParts.push(`${aiRequests.length}件`);
              return (
                <div className={`rounded-[var(--radius)] border bg-[var(--surface)] ${needsAttention ? "border-[var(--accent)]" : "border-[var(--border)]"}`}>
                  <button
                    type="button"
                    aria-expanded={requestsOpen}
                    aria-label={requestsOpen ? "店の登録依頼を閉じる" : "店の登録依頼を開く"}
                    onClick={() => setRequestsOpen((v) => !v)}
                    className="flex w-full items-center gap-2 px-3 py-2.5 text-left"
                  >
                    <IconSparkle size={16} className={needsAttention ? "shrink-0 text-[var(--accent)]" : "shrink-0 text-[var(--dim)]"} />
                    <span className="shrink-0 text-sm font-medium">店の登録依頼</span>
                    <span className={`min-w-0 flex-1 truncate text-sm ${needsAttention ? "font-semibold text-[var(--text)]" : "text-[var(--dim)]"}`}>
                      {summaryParts.join(" ・ ")}
                    </span>
                    {needsAttention && <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]" aria-hidden="true" />}
                    {requestsOpen ? <IconChevronUp size={17} className="shrink-0 text-[var(--dim)]" /> : <IconChevronDown size={17} className="shrink-0 text-[var(--dim)]" />}
                  </button>
                  {requestsOpen && (
                    <div className="border-t border-[var(--border)] px-3 pb-3 pt-2">
                      <AiRequestList requests={aiRequests.slice(0, 5)} onDelete={deleteAiRequest} existingShopNames={myShopNames} />
                      {aiRequests.length > 5 && <p className="mt-1.5 text-xs text-[var(--dim)]">直近5件を表示しています（全{aiRequests.length}件）。</p>}
                    </div>
                  )}
                </div>
              );
            })()}
            <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
              <label htmlFor="ai-search" className="flex items-center gap-1.5 text-sm font-medium">
                <IconSparkle size={16} className="text-[var(--accent)]" />
                AIに聞く（登録した店の中から）
              </label>
              <div className="mt-2 flex gap-2">
                <input
                  {...FIELDS.aiSearchOver.query}
                  id="ai-search"
                  value={aiQuery}
                  onChange={(e) => setAiQuery(e.target.value)}
                  placeholder="例: 静かに話せる和食、辛いラーメン、友達に勧めたい店"
                  className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
                />
                <button type="button" disabled={aiSearch.isPending || !aiQuery.trim()} onClick={() => aiSearch.mutate(aiQuery.trim())} className="shrink-0 rounded-lg bg-[var(--accent)] px-3 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50">
                  {aiSearch.isPending ? "検索中…" : "探す"}
                </button>
              </div>
              {aiResult && (
                <div className="mt-2 flex items-center justify-between gap-2">
                  <p role="status" className="text-sm text-[var(--dim)]">{aiResult.note}</p>
                  <button type="button" onClick={() => setAiResult(null)} className="shrink-0 text-sm text-[var(--accent)] underline">AI検索を解除</button>
                </div>
              )}
            </div>

            {!aiResult && (
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1.5 text-sm">
                  <IconSearch size={15} className="text-[var(--dim)]" />
                  <input value={keyword} onChange={(e) => setKeyword(e.target.value)} aria-label="店名・感想で絞り込み" placeholder="店名・感想で絞り込み" className="w-40 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-sm" />
                </label>
                <select aria-label="登録者で絞り込み" value={ownerFilter} onChange={(e) => setOwnerFilter(e.target.value)} className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-sm">
                  <option value="all">全員</option>
                  <option value="self">自分</option>
                  {friendNames.map((n) => <option key={n} value={n}>{n}さん</option>)}
                </select>
                <select aria-label="状態で絞り込み" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as StatusFilter)} className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-sm">
                  <option value="all">すべて</option>
                  <option value="visited">行った</option>
                  <option value="want">行きたい</option>
                </select>
                <select aria-label="エリア（都道府県）で絞り込み" value={areaFilter} onChange={(e) => setAreaFilter(e.target.value)} className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-sm">
                  <option value="all">すべてのエリア</option>
                  {areaOptions.map((p) => <option key={p} value={p}>{p}</option>)}
                </select>
                <select aria-label="並び替え" value={sortMode} onChange={(e) => setSortMode(e.target.value as SortMode)} className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-sm">
                  <option value="new">新しい順</option>
                  <option value="level">おすすめ度順</option>
                  <option value="name">名前順</option>
                </select>
              </div>
            )}

            {selectedListGroup && <ShopGroupDetail group={selectedListGroup} persist={persist} onClose={() => setSelectedKey(null)} />}

            {allShops.length === 0 ? (
              <div className="rounded-[var(--radius)] border border-dashed border-[var(--border)] bg-[var(--surface)] p-6 text-center">
                <p className="font-display text-lg font-semibold">まだ店が登録されていません</p>
                <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">行った店は店名と感想ひとことで記録できます。既存のリストからは「設定」タブで取り込めます。</p>
              </div>
            ) : visibleGroups.length === 0 ? (
              <p className="py-6 text-center text-sm text-[var(--dim)]">条件に合う店がありません。</p>
            ) : (
              <>
                <ul className="space-y-2">
                  {visibleGroups.slice(0, listShown).map((group) => (
                    <li key={group.key}>
                      <GroupedShopCard group={group} selected={selectedKey === group.key} onSelect={() => openGroup(group)} />
                      {aiResult && group.shops.map((s) => {
                        const comment = aiResult.comments.get(shopKey(s));
                        if (!comment) return null;
                        return (
                          <p key={shopKey(s)} className="mt-1 px-1 text-sm leading-relaxed text-[var(--dim)]">
                            {group.shops.length > 1 && <span className="font-medium">{s.ownerName === null ? "自分" : `${s.ownerName}さん`}: </span>}
                            {comment}
                          </p>
                        );
                      })}
                    </li>
                  ))}
                </ul>
                {visibleGroups.length > listShown && (
                  <div ref={listSentinelRef} className="pt-1 text-center">
                    <button
                      type="button"
                      onClick={() => setListShown((n) => n + LIST_PAGE_SIZE)}
                      className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm font-medium"
                    >
                      もっと見る（残り{visibleGroups.length - listShown}件）
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {loaded && tab === "map" && (
          <div className="space-y-3">
            <SectionTitle>地図</SectionTitle>
            <MapPanel
              groups={allGroups}
              selectedKey={selectedKey}
              onSelect={(key) => setSelectedKey(key)}
              detail={selectedMapGroup ? (
                <ShopGroupDetail key={selectedMapGroup.key} group={selectedMapGroup} persist={persist} onClose={() => setSelectedKey(null)} />
              ) : null}
            />
          </div>
        )}

        {loaded && tab === "nearby" && (
          <div className="space-y-3">
            <SectionTitle>近くの店</SectionTitle>
            <NearbyPanel nearbyRequests={nearbyRequests} myUserId={identity.userId} onSubmitNearby={submitNearbyRequest} onAddWant={addNearbyWant} />
          </div>
        )}

        {loaded && tab === "picks" && (
          <div className="space-y-3">
            <SectionTitle>お出かけピックアップ</SectionTitle>
            <PicksPanel
              picks={picks}
              pickRequests={pickRequests}
              myUserId={identity.userId}
              follows={follows}
              savedKeys={savedPickKeys}
              submitPickRequest={submitPickRequest}
              deletePickRequest={deletePickRequest}
              deletePick={deletePick}
              updatePickSharedWith={updatePickSharedWith}
              saveItemAsWant={savePickItemAsWant}
            />
          </div>
        )}

        {loaded && tab === "follow" && (
          <div className="space-y-3">
            <SectionTitle>フォロー</SectionTitle>
            <FollowPanel identity={identity} follows={follows} onRegister={registerFollow} onRemove={removeFollow} />
          </div>
        )}

        {loaded && tab === "settings" && (
          <div className="space-y-3">
            <SectionTitle>設定</SectionTitle>
            {pendingKey && pendingKey.userId === identity.userId && (
              <section className="rounded-[var(--radius)] border border-[var(--accent)] bg-[var(--surface)] p-4">
                <p className="text-sm leading-relaxed">専用キーの差し替えが、まだ確認できていません。キーはこの端末に保持されています。</p>
                <button type="button" onClick={() => setKeyScreenDismissed(false)} className="mt-3 rounded-lg bg-[var(--accent)] px-4 py-2 font-semibold text-[var(--on-accent)]">
                  専用キーを表示
                </button>
              </section>
            )}
            <SettingsPanel key={identity.displayName} identity={identity} onRename={rename} onImport={importShops} />
            <p className="pt-1 text-center text-xs text-[var(--dim)]">アプリのバージョン：{APP_VERSION}</p>
          </div>
        )}
      </main>

      {tab === "list" && loaded && (
        <button type="button" onClick={() => setAdding(true)} className="fixed bottom-safe-offset-28 right-4 z-30 flex items-center gap-2 rounded-full bg-[var(--accent)] px-5 py-3.5 font-semibold text-[var(--on-accent)] shadow-lg sm:right-6">
          <IconPlus size={19} />
          店を登録
        </button>
      )}

      <nav aria-label="画面切り替え" className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--border)] bg-[var(--surface)] pb-safe">
        <div className="mx-auto flex max-w-2xl">
          {TABS.map(({ key, label, Icon }) => (
            <button key={key} type="button" aria-current={tab === key ? "page" : undefined} onClick={() => setTab(key)} className={`flex flex-1 flex-col items-center gap-0.5 py-2 text-xs font-medium ${tab === key ? "text-[var(--accent)]" : "text-[var(--dim)]"}`}>
              <Icon size={21} />
              {label}
            </button>
          ))}
        </div>
      </nav>

      {adding && (
        <Sheet title="店を登録" onClose={() => setAdding(false)}>
          <ShopForm onSave={addShop} onDone={() => setAdding(false)} aiRequest={{ requests: aiRequests, onSubmit: submitAiRequest, onDelete: deleteAiRequest, existingShopNames: myShopNames }} />
        </Sheet>
      )}

      {pendingKey && pendingKey.userId === identity.userId && !keyScreenDismissed && (
        <DedicatedKeyScreen
          pending={pendingKey}
          onConfirm={() => void probeKeySwap(true)}
          onClose={() => setKeyScreenDismissed(true)}
          checking={keyChecking}
          message={keyMessage}
        />
      )}
    </div>
  );
}
