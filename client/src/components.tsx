import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { fileToBase64 } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api } from "./api";
import type { AiShopRequest, FShop, PlaceCandidate } from "./shopTypes";
import { isGrouped, registrantLabel, registrantNames, type ShopGroup } from "./shopGroups";
import { IconCamera, IconClock, IconClose, IconEdit, IconExternal, IconGlobe, IconInfo, IconNav, IconPhone, IconPin, IconShare, IconSparkle, IconStar, IconTrain, IconTrash, IconWallet } from "./icons";

export type Shop = FShop;
export type { PlaceCandidate };

const FIELDS = actionFields<typeof Actions>();

export function statusColor(shop: Pick<FShop, "status" | "ownerName">): string {
  if (shop.ownerName) return "var(--accent-friend)";
  return shop.status === "visited" ? "var(--accent)" : "var(--accent-want)";
}

export function statusLabel(shop: Pick<FShop, "status" | "ownerName">): string {
  if (shop.ownerName) return `${shop.ownerName}さんのおすすめ`;
  return shop.status === "visited" ? "行った" : "行きたい";
}

// Map pin colors per registrant. The user's own shops keep the long-
// standing status colors (行った = accent, 行きたい = accent-want);
// each followed friend gets their own color from this palette, assigned
// by their position in the friend-name order, so a pin's owner is
// recognizable at a glance. The first palette entry matches the
// historical friend color (--accent-friend).
export const FRIEND_PIN_COLORS = ["#5b7a3e", "#7c4dab", "#1f7a8c", "#c26a1b", "#b03a6b", "#4a5db0"];

export function friendPinColor(name: string, friendNames: string[]): string {
  const i = friendNames.indexOf(name);
  return FRIEND_PIN_COLORS[(i < 0 ? 0 : i) % FRIEND_PIN_COLORS.length] as string;
}

// One pin stands for a whole group. When the user registered the shop
// themselves, the pin takes their own color (by their record's status)
// even if friends registered it too; a friends-only group takes the
// color of the earliest friend (in friendNames order) in the group.
export function groupPinColor(group: ShopGroup, friendNames: string[]): string {
  const own = group.shops.find((s) => s.ownerName === null);
  if (own) return statusColor(own);
  let best: FShop | null = null;
  let bestIdx = Number.POSITIVE_INFINITY;
  for (const s of group.shops) {
    if (!s.ownerName) continue;
    const idx = friendNames.indexOf(s.ownerName);
    const v = idx < 0 ? Number.MAX_SAFE_INTEGER : idx;
    if (v < bestIdx) { bestIdx = v; best = s; }
  }
  const target = best ?? group.shops[0];
  return target?.ownerName ? friendPinColor(target.ownerName, friendNames) : "var(--accent-friend)";
}

export function mapsSearchUrl(name: string, address: string | null): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address ? `${name} ${address}` : name)}`;
}

export function directionsUrl(shop: Pick<FShop, "name" | "address" | "googlePlaceId">): string {
  // A bare "lat,lng" destination makes Google Maps pick whatever place
  // sits at those coordinates (often a different shop), so never use
  // coordinates here. With a place_id, pin the destination to the exact
  // shop; otherwise fall back to a name+address query.
  const dest = shop.address ? `${shop.name} ${shop.address}` : shop.name;
  const base = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}`;
  return shop.googlePlaceId ? `${base}&destination_place_id=${encodeURIComponent(shop.googlePlaceId)}` : base;
}

export function formatScore(v: number): string {
  return String(Math.round(v * 100) / 100);
}

// The level actually shown for a shop: the owner's own setting wins
// over the AI judgement whenever they have set one.
export function effectiveLevel(shop: Pick<FShop, "aiLevel" | "userLevel">): number | null {
  return shop.userLevel ?? shop.aiLevel;
}

export function Stars({ level }: { level: number }) {
  return (
    <span aria-label={`おすすめ度 ${level} / 5`} className="text-[var(--accent)] tracking-tight">
      {"★".repeat(level)}
      <span className="text-[var(--border)]">{"★".repeat(5 - level)}</span>
    </span>
  );
}

export function SectionTitle({ children }: { children: ReactNode }) {
  return <h2 className="font-display text-lg font-semibold text-[var(--text)]">{children}</h2>;
}

// ---------- shop card ----------

export function ShopCard({ shop, selected, onSelect }: { shop: FShop; selected?: boolean; onSelect?: () => void }) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-label={`${shop.name}の詳細を開く`}
      className={`block w-full rounded-[var(--radius)] border bg-[var(--surface)] p-3 text-left shadow-sm transition ${selected ? "border-[var(--accent)] ring-1 ring-[var(--accent)]" : "border-[var(--border)]"}`}
    >
      <div className="flex gap-3">
        {shop.photoUrl && (
          <img src={shop.photoUrl} alt={`${shop.name}の写真`} loading="lazy" decoding="async" className="h-16 w-16 shrink-0 rounded-lg object-cover" />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-display text-lg font-semibold leading-snug text-[var(--text)]">{shop.name}</span>
            <span
              className="shrink-0 rounded-full px-2 py-0.5 text-xs font-medium text-white"
              style={{ backgroundColor: statusColor(shop) }}
            >
              {statusLabel(shop)}
            </span>
          </div>
          {effectiveLevel(shop) !== null && (
            <div className="mt-0.5 flex items-center gap-2 text-sm">
              <Stars level={effectiveLevel(shop) as number} />
            </div>
          )}
          {shop.memo && <p className="mt-1 line-clamp-2 text-sm leading-relaxed text-[var(--text)]">{shop.memo}</p>}
          {shop.address && (
            <p className="mt-1 flex items-start gap-1 text-xs text-[var(--dim)]">
              <IconPin size={13} className="mt-0.5 shrink-0" />
              <span>{shop.address}</span>
            </p>
          )}
          {shop.openingHours && (
            <p className="mt-0.5 flex items-start gap-1 text-xs text-[var(--dim)]">
              <IconClock size={13} className="mt-0.5 shrink-0" />
              <span className="line-clamp-1">{shop.openingHours.split("\n")[0]}</span>
            </p>
          )}
          {(shop.nearestStation || shop.category) && (
            <p className="mt-0.5 text-xs text-[var(--dim)]">
              {[shop.category, shop.nearestStation].filter(Boolean).join(" ・ ")}
            </p>
          )}
          {(shop.googleRating !== null || shop.tabelogScore !== null) && (
            <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-[var(--dim)]">
              <IconStar size={13} className="shrink-0 text-[var(--accent)]" />
              {shop.googleRating !== null && (
                <span>Google {formatScore(shop.googleRating)}{shop.googleRatingCount !== null ? `（${shop.googleRatingCount.toLocaleString("ja-JP")}件）` : ""}</span>
              )}
              {shop.tabelogScore !== null && <span>食べログ {formatScore(shop.tabelogScore)}</span>}
            </p>
          )}
        </div>
      </div>
    </button>
  );
}

// ---------- grouped shop card (display-only merge) ----------

// One card per real-world shop. When several people registered the
// same shop, the card names every registrant ("自分と○○さんが登録")
// and keeps each person's own status, AI level and memo visible as
// separate rows — the underlying records are never merged.
export function GroupedShopCard({ group, selected, onSelect }: { group: ShopGroup; selected?: boolean; onSelect?: () => void }) {
  const rep = group.representative;
  if (!isGrouped(group)) {
    return <ShopCard shop={rep} selected={selected} onSelect={onSelect} />;
  }
  const photoShop = group.shops.find((s) => s.photoUrl) ?? rep;
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-label={`${rep.name}の詳細を開く（${registrantLabel(group)}）`}
      className={`block w-full rounded-[var(--radius)] border bg-[var(--surface)] p-3 text-left shadow-sm transition ${selected ? "border-[var(--accent)] ring-1 ring-[var(--accent)]" : "border-[var(--border)]"}`}
    >
      <div className="flex gap-3">
        {photoShop.photoUrl && (
          <img src={photoShop.photoUrl} alt={`${rep.name}の写真`} loading="lazy" decoding="async" className="h-16 w-16 shrink-0 rounded-lg object-cover" />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-display text-lg font-semibold leading-snug text-[var(--text)]">{rep.name}</span>
            <span className="shrink-0 rounded-full bg-[var(--surface-alt)] px-2 py-0.5 text-xs font-medium text-[var(--text)]">
              {registrantLabel(group)}
            </span>
          </div>
          <ul className="mt-1.5 space-y-1.5">
            {group.shops.map((s) => (
              <li key={`${s.ownerId}:${s.id}`} className="border-l-2 pl-2" style={{ borderColor: statusColor(s) }}>
                <p className="flex flex-wrap items-center gap-x-2 text-xs">
                  <span className="font-medium" style={{ color: statusColor(s) }}>{statusLabel(s)}</span>
                  {effectiveLevel(s) !== null && <Stars level={effectiveLevel(s) as number} />}
                </p>
                {s.memo && <p className="mt-0.5 line-clamp-2 text-sm leading-relaxed text-[var(--text)]">{s.memo}</p>}
              </li>
            ))}
          </ul>
          {rep.address && (
            <p className="mt-1.5 flex items-start gap-1 text-xs text-[var(--dim)]">
              <IconPin size={13} className="mt-0.5 shrink-0" />
              <span>{rep.address}</span>
            </p>
          )}
          {rep.openingHours && (
            <p className="mt-0.5 flex items-start gap-1 text-xs text-[var(--dim)]">
              <IconClock size={13} className="mt-0.5 shrink-0" />
              <span className="line-clamp-1">{rep.openingHours.split("\n")[0]}</span>
            </p>
          )}
          {(rep.nearestStation || rep.category) && (
            <p className="mt-0.5 text-xs text-[var(--dim)]">
              {[rep.category, rep.nearestStation].filter(Boolean).join(" ・ ")}
            </p>
          )}
          {(rep.googleRating !== null || rep.tabelogScore !== null) && (
            <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-[var(--dim)]">
              <IconStar size={13} className="shrink-0 text-[var(--accent)]" />
              {rep.googleRating !== null && (
                <span>Google {formatScore(rep.googleRating)}{rep.googleRatingCount !== null ? `（${rep.googleRatingCount.toLocaleString("ja-JP")}件）` : ""}</span>
              )}
              {rep.tabelogScore !== null && <span>食べログ {formatScore(rep.tabelogScore)}</span>}
            </p>
          )}
        </div>
      </div>
    </button>
  );
}

// ---------- shop form (add / edit) ----------

// Real place data attached at registration time, picked from an
// OpenStreetMap candidate (name search or nearby search). Null means the
// shop was typed in by hand (only offered when no candidate was found).
export interface ShopPlaceData {
  address: string | null;
  lat: number;
  lng: number;
  category: string | null;
  openingHours: string | null;
  osmRef: string;
}

export interface ShopSaveData {
  name: string;
  memo: string;
  status: "visited" | "want";
  photoUrl: string | null;
  place: ShopPlaceData | null;
  // The owner's own recommendation level from the edit form. Only
  // present on edits; adds pass null (follow the AI judgement).
  userLevel: number | null;
}

function distanceLabel(m: number): string {
  return m < 1000 ? `${m}m` : `${(m / 1000).toFixed(1)}km`;
}

// Shared best-effort current position for name searches: a cached fix
// is fine, and any failure (no geolocation, denial, a webview that
// never calls back) resolves to null so the search proceeds un-biased
// instead of hanging. Location is never required for a name search:
// if permission has not been granted yet, the position is skipped
// entirely so the browser's permission prompt cannot stall the search
// (on desktop that prompt can sit unanswered and freeze the form);
// the dedicated "nearby" button is the one that asks for permission.
// Even when permission is granted, the wait is capped at 3 seconds.
let cachedPosition: { lat: number; lng: number } | null = null;
function getCurrentPositionOrNull(): Promise<{ lat: number; lng: number } | null> {
  if (cachedPosition) return Promise.resolve(cachedPosition);
  return new Promise((resolve) => {
    if (!("geolocation" in navigator)) { resolve(null); return; }
    let settled = false;
    const watchdog = setTimeout(() => finish(null), 3000);
    function finish(p: { lat: number; lng: number } | null) {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      resolve(p);
    }
    const request = () => {
      try {
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            const p = { lat: pos.coords.latitude, lng: pos.coords.longitude };
            cachedPosition = p;
            finish(p);
          },
          () => finish(null),
          { timeout: 3000, maximumAge: 300000 },
        );
      } catch { finish(null); }
    };
    if (navigator.permissions?.query) {
      navigator.permissions.query({ name: "geolocation" }).then(
        (status) => { if (status.state === "granted") request(); else finish(null); },
        () => request(),
      );
    } else {
      request();
    }
  });
}

function StatusToggle({ status, onChange }: { status: "visited" | "want"; onChange: (s: "visited" | "want") => void }) {
  return (
    <fieldset>
      <legend className="mb-1 text-sm font-medium">状態</legend>
      <div className="flex gap-2">
        {([
          ["visited", "行った"],
          ["want", "行きたい"],
        ] as const).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={status === value}
            onClick={() => onChange(value)}
            className={`flex-1 rounded-lg border px-3 py-2 text-sm font-medium ${status === value ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]" : "border-[var(--border)] bg-[var(--surface)]"}`}
          >
            {label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

// Convert a picked photo file to the data URL stored in photoUrl.
// Image files are resized/compressed in the browser before saving:
// the longest side is capped at 1280px, drawn to a canvas and
// exported as JPEG (quality 0.8). If the compressed result is larger
// than the original file's data URL, the smaller original is kept.
// Non-image files, and any load/convert failure, fall back to the
// original file encoded as-is.
async function fileToPhotoDataUrl(file: File): Promise<string> {
  const toOriginal = async (): Promise<string> => {
    const encoded = await fileToBase64(file);
    return `data:${encoded.mimeType};base64,${encoded.dataBase64}`;
  };
  if (!file.type.startsWith("image/")) {
    return toOriginal();
  }
  try {
    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("image load failed"));
        image.src = objectUrl;
      });
      const naturalWidth = img.naturalWidth;
      const naturalHeight = img.naturalHeight;
      if (!naturalWidth || !naturalHeight) {
        return await toOriginal();
      }
      const maxSide = 1280;
      const longest = Math.max(naturalWidth, naturalHeight);
      const scale = longest > maxSide ? maxSide / longest : 1;
      const width = Math.max(1, Math.round(naturalWidth * scale));
      const height = Math.max(1, Math.round(naturalHeight * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        return await toOriginal();
      }
      ctx.drawImage(img, 0, 0, width, height);
      const compressed = canvas.toDataURL("image/jpeg", 0.8);
      if (!compressed.startsWith("data:image/jpeg;base64,")) {
        return await toOriginal();
      }
      const original = await toOriginal();
      return compressed.length < original.length ? compressed : original;
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  } catch {
    return toOriginal();
  }
}

function PhotoPicker({ photoUrl, onPick }: { photoUrl: string | null; onPick: (file: File | undefined) => void }) {
  return (
    <div>
      <span className="mb-1 block text-sm font-medium">写真（任意）</span>
      <div className="flex items-center gap-3">
        {photoUrl && <img src={photoUrl} alt="添付する写真のプレビュー" className="h-16 w-16 rounded-lg object-cover" />}
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-medium">
          <IconCamera size={16} />
          写真を選ぶ
          <input
            type="file"
            accept="image/*"
            aria-label="写真を選ぶ"
            className="sr-only"
            onChange={(e) => onPick(e.target.files?.[0])}
          />
        </label>
      </div>
    </div>
  );
}

function MemoField({ memo, onChange }: { memo: string; onChange: (v: string) => void }) {
  return (
    <div>
      <label htmlFor="shop-memo" className="mb-1 block text-sm font-medium">感想メモ</label>
      <textarea
        {...FIELDS.addShop.memo}
        id="shop-memo"
        value={memo}
        onChange={(e) => onChange(e.target.value)}
        rows={4}
        placeholder="味の感想、また行きたいか、ひとことでも"
        className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-base"
      />
      <p className="mt-1 text-xs text-[var(--dim)]">おすすめ度は、この感想文からAIが判定します。下の「おすすめ度」で自分でも変更できます。</p>
    </div>
  );
}

// ---------- Muse lookup requests (test feature) ----------

export interface AiRequestInput {
  name: string;
  areaHint: string;
  status: "visited" | "want";
  memo: string;
  photoUrl: string | null;
  lat: number | null;
  lng: number | null;
}

export interface AiRequestProps {
  requests: AiShopRequest[];
  onSubmit: (input: AiRequestInput) => Promise<void>;
  onDelete?: (request: AiShopRequest) => Promise<void>;
  existingShopNames?: string[];
}

export function aiRequestStateLabel(state: string): string {
  if (state === "done") return "登録完了";
  if (state === "not_found") return "見つからなかった";
  if (state === "ambiguous") return "確認が必要";
  if (state === "error") return "処理エラー";
  return "処理待ち";
}

// Whether the shop a finished request produced is still in the
// user's own shop list. The request only carries the name as typed
// plus the processor's result note (which names the resolved shop),
// so existence is judged by matching either against current shop
// names. When the caller does not pass the names, assume the shop
// exists (previous behaviour).
function requestShopExists(r: AiShopRequest, existingShopNames: string[] | undefined): boolean {
  if (!existingShopNames) return true;
  const note = r.resultNote ?? "";
  return existingShopNames.some((n) => n === r.name || note.includes(n) || n.includes(r.name) || r.name.includes(n));
}

export function AiRequestList({ requests, onDelete, existingShopNames }: { requests: AiShopRequest[]; onDelete?: (request: AiShopRequest) => Promise<void>; existingShopNames?: string[] }) {
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState("");
  if (requests.length === 0) return null;

  const handleDelete = async (r: AiShopRequest) => {
    if (!onDelete) return;
    setDeleteError("");
    setDeletingId(r.id);
    try {
      await onDelete(r);
      setConfirmingId(null);
    } catch (e) {
      setDeleteError(e instanceof Error ? e.message : "依頼履歴を削除できませんでした。");
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div>
      <ul className="space-y-1.5">
        {requests.map((r) => {
          const shopExists = requestShopExists(r, existingShopNames);
          const doneButGone = r.state === "done" && !shopExists;
          // The processor's note can itself claim the shop is in the
          // list; drop that sentence when the shop is actually gone.
          const noteText = doneButGone && r.resultNote
            ? r.resultNote.replace(/店は下の一覧に出ています。?/g, "").trim()
            : r.resultNote;
          return (
            <li key={r.id} className="flex items-start justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2">
              <div className="flex min-w-0 gap-2">
                {r.photoUrl && <img src={r.photoUrl} alt="" loading="lazy" decoding="async" className="h-10 w-10 shrink-0 rounded-md object-cover" />}
                <div className="min-w-0">
                  <p className="text-sm font-medium leading-snug">
                    {r.name}
                    {r.areaHint && <span className="ml-1.5 text-xs font-normal text-[var(--dim)]">{r.areaHint}</span>}
                  </p>
                  <p className="mt-0.5 text-xs text-[var(--dim)]">
                    {new Date(r.createdAt).toLocaleString("ja-JP")}に依頼 ・ {r.status === "want" ? "行きたい" : "行った"}
                    {r.lat !== null && r.lng !== null ? " ・ 位置情報あり" : ""}
                  </p>
                  {r.state === "ambiguous" && noteText ? (
                    <div className="mt-1 rounded-md bg-[var(--surface-alt)] p-2">
                      <p className="text-xs font-medium">候補が複数あります。チャットでお知らせください</p>
                      <p className="mt-0.5 whitespace-pre-wrap text-xs leading-relaxed text-[var(--dim)]">{noteText}</p>
                    </div>
                  ) : noteText ? (
                    <p className="mt-0.5 whitespace-pre-wrap text-xs leading-relaxed text-[var(--dim)]">{noteText}</p>
                  ) : null}
                  {r.state === "done" && shopExists && <p className="mt-0.5 text-xs text-[var(--dim)]">店は下の一覧に出ています。</p>}
                  {doneButGone && <p className="mt-0.5 text-xs leading-relaxed text-[var(--dim)]">この店は現在の一覧にありません（削除済みの可能性があります）。不要なら、この履歴は削除できます。</p>}
                  {r.state === "not_found" && <p className="mt-0.5 text-xs text-[var(--dim)]">店名や場所の手がかりを変えて、もう一度登録してみてください。</p>}
                </div>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1.5">
                <span
                  className={`rounded-full px-2 py-0.5 text-xs font-medium ${r.state === "done" ? "text-white" : r.state === "ambiguous" ? "text-white" : "border border-[var(--border)] text-[var(--dim)]"}`}
                  style={r.state === "done" ? { backgroundColor: "var(--accent-friend)" } : r.state === "ambiguous" ? { backgroundColor: "var(--accent)" } : undefined}
                >
                  {aiRequestStateLabel(r.state)}
                </span>
                {onDelete && (confirmingId === r.id ? (
                  <span className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={deletingId === r.id}
                      onClick={() => void handleDelete(r)}
                      className="rounded-lg bg-[var(--accent)] px-2 py-1 text-xs font-semibold text-[var(--on-accent)] disabled:opacity-50"
                    >
                      {deletingId === r.id ? "削除中…" : "本当に削除"}
                    </button>
                    <button type="button" onClick={() => setConfirmingId(null)} className="rounded-lg border border-[var(--border)] px-2 py-1 text-xs">
                      やめる
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => { setConfirmingId(r.id); setDeleteError(""); }}
                    aria-label={`${r.name}の依頼履歴を削除`}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-2 py-1 text-xs text-[var(--dim)]"
                  >
                    <IconTrash size={13} /> 履歴を削除
                  </button>
                ))}
              </div>
            </li>
          );
        })}
      </ul>
      {deleteError && <p role="alert" className="mt-1.5 text-sm text-[var(--accent)]">{deleteError}</p>}
    </div>
  );
}

// Unified registration form — the only way to add a shop.
// The user fills in name / area hint / visited-or-want / memo /
// photo and submits; the space only creates a pending request in
// Firestore ai_requests and the user's Muse identifies the real
// shop afterwards. Location is never attached automatically:
// opening the form does not fetch it, because the shop may be far
// from where the user is now. The user attaches the current
// position only when they choose to, via the attach button.
function ShopAddForm({ onDone, aiRequest }: { onSave?: (data: ShopSaveData) => Promise<void>; onDone: () => void; aiRequest?: AiRequestProps }) {
  const [name, setName] = useState("");
  const [areaHint, setAreaHint] = useState("");
  const [status, setStatus] = useState<"visited" | "want">("visited");
  const [memo, setMemo] = useState("");
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [nameError, setNameError] = useState("");
  const [formError, setFormError] = useState("");
  const [sentNote, setSentNote] = useState("");
  const [sending, setSending] = useState(false);
  const [location, setLocation] = useState<{ lat: number; lng: number } | null>(null);
  const [locating, setLocating] = useState(false);
  const [locationNote, setLocationNote] = useState("");

  // Location stays unattached by default. It is fetched only when
  // the user presses the attach button below — a shop being
  // registered can be far away, so the current position is not
  // always a useful hint.
  const attachLocationManually = () => {
    if (!("geolocation" in navigator)) {
      setLocationNote("この環境では位置情報を取得できません。場所の手がかりを入力してください。");
      return;
    }
    setLocating(true);
    setLocationNote("");
    let settled = false;
    const watchdog = setTimeout(() => {
      if (settled) return;
      settled = true;
      setLocating(false);
      setLocationNote("位置情報の取得がタイムアウトしました。場所の手がかりを入力しても登録できます。");
    }, 12000);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        setLocating(false);
        const p = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        setLocation(p);
        setLocationNote("位置情報を添付しました。");
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        setLocating(false);
        setLocationNote("位置情報を取得できませんでした。場所の手がかりを入力してください。");
      },
      { timeout: 10000, maximumAge: 60000 },
    );
  };

  const onPickPhoto = async (file: File | undefined) => {
    if (!file) return;
    setPhotoUrl(await fileToPhotoDataUrl(file));
  };

  const submit = async () => {
    if (!name.trim()) { setNameError("店名を入力してください"); return; }
    if (!aiRequest) { setFormError("依頼の送信先が設定されていません。"); return; }
    setNameError("");
    setFormError("");
    setSentNote("");
    setSending(true);
    try {
      // Only the location the user explicitly attached is sent;
      // submitting never triggers a location fetch.
      await aiRequest.onSubmit({
        name: name.trim(),
        areaHint: areaHint.trim(),
        status,
        memo,
        photoUrl,
        lat: location?.lat ?? null,
        lng: location?.lng ?? null,
      });
      setName("");
      setAreaHint("");
      setMemo("");
      setPhotoUrl(null);
      setLocation(null);
      setLocationNote("");
      setSentNote("依頼を送りました。AIが店を特定して、住所・営業時間・電話番号・公式サイト・最寄り駅・価格帯・Google評価や食べログの点数などの情報もあわせて登録します。登録が終わると下の一覧に店が出て、依頼の状態が「登録完了」になります。見つからなかったり候補が複数ある場合は、依頼一覧とチャットでお知らせします。");
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "依頼を送れませんでした。");
    } finally {
      setSending(false);
    }
  };

  const requests = aiRequest?.requests ?? [];

  return (
    <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <p className="text-sm leading-relaxed text-[var(--dim)]">
        店名と分かる範囲の手がかりを入れて送信すると、AIが店を特定して登録します。営業時間・電話番号・公式サイト・Google評価や食べログの点数などの一般情報もAIが調べて付けます。あとは登録されるのを待つだけです。
      </p>
      <div>
        <label htmlFor="shop-reg-name" className="mb-1 block text-sm font-medium">店名（必須）</label>
        <input
          {...FIELDS.addShop.name}
          id="shop-reg-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="例: さくら食堂"
          className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-base"
        />
        {nameError && <p role="alert" className="mt-1 text-sm text-[var(--accent)]">{nameError}</p>}
      </div>
      <div>
        <label htmlFor="shop-reg-area" className="mb-1 block text-sm font-medium">住所・場所の手がかり（任意）</label>
        <input
          {...FIELDS.resolvePlaceByName.area}
          id="shop-reg-area"
          value={areaHint}
          onChange={(e) => setAreaHint(e.target.value)}
          placeholder="例: 新宿駅西口の近く"
          className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
        />
        <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
          絞り込める程度に入れると特定が速くなります。位置情報は自動では付きません。店が今いる場所の近くなら、必要なときだけ現在地を添付できます。遠くの店は添付せず、この手がかりで伝えてください。
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {location ? (
            <>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-alt)] px-2.5 py-1 text-xs font-medium">
                <IconPin size={13} />
                位置情報あり（{location.lat.toFixed(4)}, {location.lng.toFixed(4)}）
              </span>
              <button type="button" onClick={() => { setLocation(null); setLocationNote("位置情報の添付を取り消しました。"); }} className="text-sm text-[var(--accent)] underline">
                取り消す
              </button>
            </>
          ) : (
            <button type="button" disabled={locating} onClick={attachLocationManually} className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-medium disabled:opacity-50">
              <IconNav size={14} />
              {locating ? "取得中…" : "現在地を添付する"}
            </button>
          )}
          {locationNote && <span className="text-xs text-[var(--dim)]">{locationNote}</span>}
        </div>
      </div>
      <StatusToggle status={status} onChange={setStatus} />
      <div>
        <label htmlFor="shop-reg-memo" className="mb-1 block text-sm font-medium">感想メモ（任意）</label>
        <textarea
          {...FIELDS.addShop.memo}
          id="shop-reg-memo"
          value={memo}
          onChange={(e) => setMemo(e.target.value)}
          rows={4}
          placeholder="味の感想、また行きたいか、ひとことでも。登録時にそのまま付きます"
          className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-base"
        />
        <p className="mt-1 text-xs text-[var(--dim)]">おすすめ度は、この感想文からAIが判定します。</p>
      </div>
      <PhotoPicker photoUrl={photoUrl} onPick={(f) => void onPickPhoto(f)} />
      {photoUrl && (
        <button type="button" onClick={() => setPhotoUrl(null)} className="text-sm text-[var(--accent)] underline">写真を取り消す</button>
      )}
      {formError && <p role="alert" className="text-sm text-[var(--accent)]">{formError}</p>}
      {sentNote && (
        <div role="status" className="rounded-lg bg-[var(--surface-alt)] p-3">
          <p className="flex items-center gap-1.5 text-sm font-medium"><IconSparkle size={15} className="text-[var(--accent)]" /> AIが店を特定して登録します</p>
          <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">{sentNote}</p>
        </div>
      )}
      <div className="flex gap-2 pt-1">
        <button
          type="submit"
          disabled={sending}
          className="flex-1 rounded-lg bg-[var(--accent)] px-4 py-2.5 font-semibold text-[var(--on-accent)] disabled:opacity-50"
        >
          {sending ? "送信中…" : "登録を依頼する"}
        </button>
        <button type="button" onClick={onDone} className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5">
          {sentNote ? "閉じる" : "キャンセル"}
        </button>
      </div>
      {requests.length > 0 && (
        <div className="border-t border-[var(--border)] pt-3">
          <p className="mb-1.5 text-sm font-medium">自分の依頼</p>
          <AiRequestList requests={requests} onDelete={aiRequest?.onDelete} existingShopNames={aiRequest?.existingShopNames} />
        </div>
      )}
    </form>
  );
}

// Star picker for the owner's own recommendation level. Tapping a
// star sets the level; tapping the currently selected star again (or
// the clear button) unsets it, which means "follow the AI judgement".
function LevelPicker({
  value,
  aiLevel,
  onChange,
}: {
  value: number | null;
  aiLevel: number | null;
  onChange: (v: number | null) => void;
}) {
  return (
    <fieldset>
      <legend className="mb-1 text-sm font-medium">おすすめ度</legend>
      <div className="flex items-center gap-1" role="group" aria-label="おすすめ度を選ぶ">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            aria-label={`おすすめ度を${n}にする`}
            aria-pressed={value === n}
            onClick={() => onChange(value === n ? null : n)}
            className={`rounded-lg px-2 py-1 text-2xl leading-none ${value !== null && n <= value ? "text-[var(--accent)]" : "text-[var(--border)]"}`}
          >
            ★
          </button>
        ))}
        {value !== null && (
          <button
            type="button"
            onClick={() => onChange(null)}
            className="ml-2 rounded-lg border border-[var(--border)] px-2.5 py-1 text-xs text-[var(--dim)]"
          >
            解除する
          </button>
        )}
      </div>
      <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
        {value !== null
          ? "あなたが設定したおすすめ度です。AIが判定し直しても、この値が優先して表示されます。"
          : aiLevel !== null
            ? `いまはAIの判定（★${aiLevel}）が表示されています。星をタップすると自分の値に変えられます。`
            : "まだAIの判定がありません。星をタップすると自分の値として設定できます。"}
      </p>
    </fieldset>
  );
}

// Edit form: name/memo/status/photo plus the owner's own
// recommendation level. Place data is managed separately
// in the detail view, so an edit never touches it.
function ShopEditForm({
  initial,
  onSave,
  onDone,
}: {
  initial: FShop;
  onSave: (data: ShopSaveData) => Promise<void>;
  onDone: () => void;
}) {
  const [name, setName] = useState(initial.name);
  const [memo, setMemo] = useState(initial.memo);
  const [status, setStatus] = useState<"visited" | "want">(initial.status);
  // Starts from the level currently shown (the owner's own value if
  // set, otherwise the AI judgement). levelTouched distinguishes
  // "the user picked a level here" from "left as-is": saving without
  // touching the stars keeps the previous state, so editing only the
  // memo never silently freezes the AI level as a manual one.
  const [level, setLevel] = useState<number | null>(effectiveLevel(initial));
  const [levelTouched, setLevelTouched] = useState(false);
  const [nameError, setNameError] = useState("");
  const [photoUrl, setPhotoUrl] = useState<string | null>(initial.photoUrl);
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);

  const onPickPhoto = async (file: File | undefined) => {
    if (!file) return;
    setPhotoUrl(await fileToPhotoDataUrl(file));
  };

  const submit = async () => {
    if (!name.trim()) { setNameError("店名を入力してください"); return; }
    setNameError("");
    setSaving(true);
    try {
      await onSave({ name: name.trim(), memo, status, photoUrl, place: null, userLevel: levelTouched ? level : initial.userLevel });
      onDone();
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "保存できませんでした。");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="space-y-3"
      onSubmit={(event) => { event.preventDefault(); void submit(); }}
    >
      <div>
        <label htmlFor="shop-name" className="mb-1 block text-sm font-medium">店名</label>
        <input
          {...FIELDS.addShop.name}
          id="shop-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="例: 麺屋 悠"
          className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-base"
        />
        {nameError && <p role="alert" className="mt-1 text-sm text-[var(--accent)]">{nameError}</p>}
      </div>
      <MemoField memo={memo} onChange={setMemo} />
      <LevelPicker
        value={level}
        aiLevel={initial.aiLevel}
        onChange={(v) => { setLevel(v); setLevelTouched(true); }}
      />
      <StatusToggle status={status} onChange={setStatus} />
      <PhotoPicker photoUrl={photoUrl} onPick={(f) => void onPickPhoto(f)} />
      {formError && <p role="alert" className="text-sm text-[var(--accent)]">{formError}</p>}
      <div className="flex gap-2 pt-1">
        <button
          type="submit"
          disabled={saving}
          className="flex-1 rounded-lg bg-[var(--accent)] px-4 py-2.5 font-semibold text-[var(--on-accent)] disabled:opacity-50"
        >
          {saving ? "保存中…" : "変更を保存"}
        </button>
        <button type="button" onClick={onDone} className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5">
          キャンセル
        </button>
      </div>
    </form>
  );
}

export function ShopForm({
  initial,
  onSave,
  onDone,
  aiRequest,
}: {
  initial?: FShop;
  onSave: (data: ShopSaveData) => Promise<void>;
  onDone: () => void;
  aiRequest?: AiRequestProps;
}) {
  if (initial) return <ShopEditForm initial={initial} onSave={onSave} onDone={onDone} />;
  return <ShopAddForm onSave={onSave} onDone={onDone} aiRequest={aiRequest} />;
}

// ---------- shop detail ----------

export interface ShopPersist {
  saveShop: (data: ShopSaveData, shop: FShop) => Promise<void>;
  saveAi: (shop: FShop, level: number, reason: string) => Promise<void>;
  applyPlace: (shop: FShop, candidate: PlaceCandidate) => Promise<void>;
  clearPlace: (shop: FShop) => Promise<void>;
  remove: (shop: FShop) => Promise<void>;
  judgeAfterCreate?: (shop: FShop) => void;
}

export function ShopDetail({ shop, isOwn, persist, onClose, embedded }: { shop: FShop; isOwn: boolean; persist: ShopPersist; onClose: () => void; embedded?: boolean }) {
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [area, setArea] = useState("");
  const [candidates, setCandidates] = useState<PlaceCandidate[] | null>(null);
  const [placeNote, setPlaceNote] = useState("");
  const [xDraft, setXDraft] = useState<string | null>(null);
  const [actionError, setActionError] = useState("");
  const detailRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (embedded) return;
    detailRef.current?.scrollIntoView({ behavior: "auto", block: "start" });
  }, [shop.id, embedded]);

  // Entering edit mode swaps the tall detail for the much shorter
  // form in place. The document shrinks, but the browser keeps the
  // old scroll offset — which was deep at the detail's bottom, where
  // the 編集 button sits — so the viewport lands in the list below
  // and the form sits unseen above it. Bring the form into view the
  // moment edit mode starts (this also covers a record edited inside
  // a grouped detail, where the mount effect above is skipped).
  useEffect(() => {
    if (editing) {
      detailRef.current?.scrollIntoView({ behavior: "auto", block: "start" });
    }
  }, [editing]);

  const judge = useMutation({
    mutationFn: () => api.judgeByText({ name: shop.name, memo: shop.memo }),
    onSuccess: async (data) => { await persist.saveAi(shop, data.level, data.reason); },
    onError: (e) => setActionError(e instanceof Error ? e.message : "判定できませんでした。"),
  });
  const remove = useMutation({
    mutationFn: () => persist.remove(shop),
    onSuccess: onClose,
    onError: (e) => setActionError(e instanceof Error ? e.message : "削除できませんでした。"),
  });
  const resolve = useMutation({
    mutationFn: async () => {
      const pos = await getCurrentPositionOrNull();
      return api.resolvePlaceByName({ name: shop.name, area: area.trim(), lat: pos?.lat ?? null, lng: pos?.lng ?? null });
    },
    onSuccess: (data) => {
      setCandidates(data.candidates);
      setPlaceNote(data.candidates.length === 0 ? "候補が見つかりませんでした。エリアの手がかりを変えてもう一度お試しください。" : "");
    },
    onError: (e) => setPlaceNote(e instanceof Error ? e.message : "場所の検索に失敗しました。"),
  });
  const apply = useMutation({
    mutationFn: (candidate: PlaceCandidate) => persist.applyPlace(shop, candidate),
    onSuccess: () => { setCandidates(null); setPlaceNote(""); },
    onError: (e) => setPlaceNote(e instanceof Error ? e.message : "保存できませんでした。"),
  });
  const clearPlace = useMutation({
    mutationFn: () => persist.clearPlace(shop),
    onError: () => {},
  });
  const draft = useMutation({
    mutationFn: () => api.draftXPostByData({ name: shop.name, memo: shop.memo, status: shop.status, address: shop.address }),
    onSuccess: (data) => setXDraft(data.text),
    onError: (e) => setActionError(e instanceof Error ? e.message : "下書きを作れませんでした。"),
  });

  if (editing && isOwn) {
    return (
      <div ref={detailRef} className={embedded ? "" : "rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"}>
        <ShopForm
          initial={shop}
          onSave={async (data) => { await persist.saveShop(data, shop); setEditing(false); }}
          onDone={() => setEditing(false)}
        />
      </div>
    );
  }

  const xIntentUrl = xDraft ? `https://x.com/intent/post?text=${encodeURIComponent(xDraft)}` : null;
  const telHref = shop.phone ? `tel:${shop.phone.replace(/[^\d+]/g, "")}` : null;
  const websiteHref = shop.website && /^https?:\/\//i.test(shop.website.trim()) ? shop.website.trim() : null;
  const tabelogHref = shop.tabelogUrl && /^https?:\/\//i.test(shop.tabelogUrl.trim()) ? shop.tabelogUrl.trim() : null;
  const hasShopInfo = !!(shop.description || shop.openingHours || shop.regularHoliday || shop.nearestStation || shop.priceRange || shop.phone || shop.website || shop.googleRating !== null || shop.tabelogScore !== null || shop.tabelogUrl);

  return (
    <div ref={detailRef} className={embedded ? "" : "rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4 shadow-sm"}>
      {!embedded && (
        <div className="flex items-start justify-between gap-2">
          <h3 className="font-display text-xl font-semibold leading-snug">{shop.name}</h3>
          <button type="button" onClick={onClose} aria-label="詳細を閉じる" className="rounded-full border border-[var(--border)] p-1.5">
            <IconClose size={16} />
          </button>
        </div>
      )}
      <p className="mt-1 text-sm">
        <span className="mr-2 inline-block rounded-full px-2 py-0.5 text-xs font-medium text-white" style={{ backgroundColor: statusColor(shop) }}>
          {statusLabel(shop)}
        </span>
        <span className="text-[var(--dim)]">{new Date(shop.createdAt).toLocaleDateString("ja-JP")}に登録</span>
      </p>
      {shop.photoUrl && <img src={shop.photoUrl} alt={`${shop.name}の写真`} className="mt-3 max-h-64 w-full rounded-lg object-cover" />}
      {shop.memo ? (
        <p className="mt-3 whitespace-pre-wrap text-base leading-relaxed">{shop.memo}</p>
      ) : (
        <p className="mt-3 text-sm text-[var(--dim)]">感想メモはまだありません。</p>
      )}

      <div className="mt-3 rounded-lg bg-[var(--surface-alt)] p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-sm font-medium">
            <IconSparkle size={16} className="text-[var(--accent)]" />
            {shop.userLevel !== null ? "おすすめ度（あなたの設定）" : "AIのおすすめ判定"}
          </span>
          {effectiveLevel(shop) !== null && <Stars level={effectiveLevel(shop) as number} />}
        </div>
        {shop.userLevel !== null && (
          <p className="mt-1 text-xs text-[var(--dim)]">
            あなたが設定した値です。編集から変更できます。
            {shop.aiLevel !== null && shop.aiLevel !== shop.userLevel ? `（AIの判定は★${shop.aiLevel}でした）` : ""}
          </p>
        )}
        {shop.aiReason ? (
          <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">{shop.aiReason}</p>
        ) : shop.userLevel === null ? (
          <p className="mt-1 text-sm text-[var(--dim)]">まだ判定していません。</p>
        ) : null}
        {isOwn && (
          <>
            <button
              type="button"
              disabled={judge.isPending || !shop.memo.trim()}
              onClick={() => judge.mutate()}
              className="mt-2 rounded-lg border border-[var(--accent)] px-3 py-1.5 text-sm font-medium text-[var(--accent)] disabled:opacity-40"
            >
              {judge.isPending ? "判定中…" : shop.aiLevel !== null ? "もう一度判定する" : "判定する"}
            </button>
            {!shop.memo.trim() && <p className="mt-1 text-xs text-[var(--dim)]">感想メモを書くと判定できます。</p>}
          </>
        )}
      </div>

      {hasShopInfo && (
        <div className="mt-3">
          <span className="flex items-center gap-1.5 text-sm font-medium">
            <IconInfo size={16} className="text-[var(--accent)]" />
            店の情報
          </span>
          <div className="mt-1.5 space-y-2">
            {(shop.googleRating !== null || shop.tabelogScore !== null || shop.tabelogUrl) && (
              <div className="flex flex-wrap gap-2">
                {shop.googleRating !== null && (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-alt)] px-2.5 py-1 text-sm">
                    <IconStar size={14} className="text-[var(--accent)]" />
                    <span className="text-xs font-medium text-[var(--dim)]">Google評価</span>
                    <span className="font-semibold">{formatScore(shop.googleRating)}</span>
                    {shop.googleRatingCount !== null && <span className="text-xs text-[var(--dim)]">（{shop.googleRatingCount.toLocaleString("ja-JP")}件）</span>}
                  </span>
                )}
                {(shop.tabelogScore !== null || shop.tabelogUrl) && (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-alt)] px-2.5 py-1 text-sm">
                    <IconStar size={14} className="text-[var(--accent)]" />
                    <span className="text-xs font-medium text-[var(--dim)]">食べログ</span>
                    {shop.tabelogScore !== null && <span className="font-semibold">{formatScore(shop.tabelogScore)}</span>}
                    {tabelogHref ? (
                      <a href={tabelogHref} target="_blank" rel="noopener" aria-label={`${shop.name}の食べログページを開く`} className="inline-flex items-center gap-0.5 text-xs font-medium text-[var(--accent-want)] underline">
                        ページを開く
                        <IconExternal size={12} className="shrink-0" />
                      </a>
                    ) : shop.tabelogUrl ? (
                      <span className="break-all text-xs">{shop.tabelogUrl}</span>
                    ) : null}
                  </span>
                )}
              </div>
            )}
            {shop.description && (
              <p className="whitespace-pre-wrap text-sm leading-relaxed">{shop.description}</p>
            )}
            {shop.openingHours && (
              <div className="flex items-start gap-2 text-sm">
                <IconClock size={15} className="mt-0.5 shrink-0 text-[var(--dim)]" />
                <div className="min-w-0">
                  <span className="text-xs font-medium text-[var(--dim)]">営業時間</span>
                  <p className="whitespace-pre-wrap leading-relaxed">{shop.openingHours}</p>
                </div>
              </div>
            )}
            {shop.regularHoliday && (
              <div className="flex items-start gap-2 text-sm">
                <IconClock size={15} className="mt-0.5 shrink-0 text-[var(--dim)]" />
                <div className="min-w-0">
                  <span className="text-xs font-medium text-[var(--dim)]">定休日</span>
                  <p className="whitespace-pre-wrap leading-relaxed">{shop.regularHoliday}</p>
                </div>
              </div>
            )}
            {shop.nearestStation && (
              <p className="flex items-start gap-2 text-sm">
                <IconTrain size={15} className="mt-0.5 shrink-0 text-[var(--dim)]" />
                <span><span className="mr-1.5 text-xs font-medium text-[var(--dim)]">最寄り駅</span>{shop.nearestStation}</span>
              </p>
            )}
            {shop.priceRange && (
              <p className="flex items-start gap-2 text-sm">
                <IconWallet size={15} className="mt-0.5 shrink-0 text-[var(--dim)]" />
                <span><span className="mr-1.5 text-xs font-medium text-[var(--dim)]">価格帯</span>{shop.priceRange}</span>
              </p>
            )}
            {shop.phone && (
              <p className="flex items-start gap-2 text-sm">
                <IconPhone size={15} className="mt-0.5 shrink-0 text-[var(--dim)]" />
                <span>
                  <span className="mr-1.5 text-xs font-medium text-[var(--dim)]">電話</span>
                  {telHref ? (
                    <a href={telHref} className="font-medium text-[var(--accent-want)] underline" aria-label={`${shop.name}に電話する ${shop.phone}`}>{shop.phone}</a>
                  ) : (
                    <span>{shop.phone}</span>
                  )}
                </span>
              </p>
            )}
            {shop.website && (
              <p className="flex items-start gap-2 text-sm">
                <IconGlobe size={15} className="mt-0.5 shrink-0 text-[var(--dim)]" />
                <span className="min-w-0">
                  <span className="mr-1.5 text-xs font-medium text-[var(--dim)]">公式サイト</span>
                  {websiteHref ? (
                    <a href={websiteHref} target="_blank" rel="noopener" className="inline-flex items-center gap-1 break-all font-medium text-[var(--accent-want)] underline">
                      {shop.website}
                      <IconExternal size={13} className="shrink-0" />
                    </a>
                  ) : (
                    <span className="break-all">{shop.website}</span>
                  )}
                </span>
              </p>
            )}
          </div>
        </div>
      )}

      <div className="mt-3">
        <span className="flex items-center gap-1.5 text-sm font-medium">
          <IconPin size={16} className="text-[var(--accent)]" />
          場所
        </span>
        {shop.address ? (
          <div className="mt-1 space-y-1">
            <p className="text-sm">{shop.address}</p>
            {shop.category && <p className="text-xs text-[var(--dim)]">ジャンル: {shop.category}</p>}
            <div className="flex flex-wrap gap-2 pt-1">
              <a href={directionsUrl(shop)} target="_blank" rel="noopener" className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-medium">
                ルート案内を開く
              </a>
              {isOwn && (
                <button type="button" onClick={() => clearPlace.mutate()} className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--dim)]">
                  場所を取り消す
                </button>
              )}
            </div>
          </div>
        ) : isOwn ? (
          <div className="mt-1 space-y-2">
            <p className="text-sm text-[var(--dim)]">住所・座標は未登録です。店名から候補を検索できます。</p>
            <div className="flex gap-2">
              <input
                {...FIELDS.resolvePlaceByName.area}
                value={area}
                onChange={(e) => setArea(e.target.value)}
                aria-label="エリアの手がかり"
                placeholder="エリアの手がかり（例: 新宿駅周辺）"
                className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
              />
              <button
                type="button"
                disabled={resolve.isPending}
                onClick={() => resolve.mutate()}
                className="shrink-0 rounded-lg bg-[var(--accent)] px-3 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50"
              >
                {resolve.isPending ? "検索中…" : "場所を調べる"}
              </button>
            </div>
            <a href={mapsSearchUrl(shop.name, null)} target="_blank" rel="noopener" className="inline-block text-sm text-[var(--accent-want)] underline">
              Googleマップで「{shop.name}」を検索する
            </a>
            {placeNote && <p role="status" className="text-sm text-[var(--dim)]">{placeNote}</p>}
            {candidates && candidates.length > 0 && (
              <ul className="space-y-2">
                {candidates.map((c) => (
                  <li key={c.osmRef} className="rounded-lg border border-[var(--border)] p-2.5">
                    <p className="text-sm font-medium">{c.name}</p>
                    {c.address && <p className="text-xs text-[var(--dim)]">{c.address}</p>}
                    {c.distanceM !== null && <p className="text-xs text-[var(--dim)]">現在地から約{distanceLabel(c.distanceM)}</p>}
                    <button
                      type="button"
                      disabled={apply.isPending}
                      onClick={() => apply.mutate(c)}
                      className="mt-1.5 rounded-lg border border-[var(--accent)] px-3 py-1 text-sm font-medium text-[var(--accent)] disabled:opacity-50"
                    >
                      この場所にする
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <p className="mt-1 text-sm text-[var(--dim)]">住所・座標は未登録です。</p>
        )}
      </div>

      <div className="mt-4 border-t border-[var(--border)] pt-3">
        <button
          type="button"
          disabled={draft.isPending}
          onClick={() => draft.mutate()}
          className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-medium disabled:opacity-50"
        >
          <IconShare size={16} />
          {draft.isPending ? "下書きを作成中…" : "X投稿の下書きを作る"}
        </button>
        {xDraft && xIntentUrl && (
          <div className="mt-2 rounded-lg bg-[var(--surface-alt)] p-3">
            <p className="whitespace-pre-wrap text-sm leading-relaxed">{xDraft}</p>
            <a
              href={xIntentUrl}
              target="_blank"
              rel="noopener"
              className="mt-2 inline-block rounded-lg bg-[var(--text)] px-3 py-2 text-sm font-semibold text-[var(--bg)]"
            >
              Xの投稿画面をこの文章で開く
            </a>
            <p className="mt-1 text-xs text-[var(--dim)]">投稿するかどうかは、開いた画面でご自身で決めてください。</p>
          </div>
        )}
      </div>

      {actionError && <p role="alert" className="mt-2 text-sm text-[var(--accent)]">{actionError}</p>}

      {isOwn && (
        <div className="mt-4 flex gap-2 border-t border-[var(--border)] pt-3">
          <button type="button" onClick={() => setEditing(true)} className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-medium">
            <IconEdit size={15} /> 編集
          </button>
          {confirmDelete ? (
            <>
              <button type="button" disabled={remove.isPending} onClick={() => remove.mutate()} className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50">
                <IconTrash size={15} /> 本当に削除する
              </button>
              <button type="button" onClick={() => setConfirmDelete(false)} className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm">
                やめる
              </button>
            </>
          ) : (
            <button type="button" onClick={() => setConfirmDelete(true)} className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-2 text-sm text-[var(--dim)]">
              <IconTrash size={15} /> 削除
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ---------- grouped shop detail ----------

// Detail view for a display group. A single-record group is just the
// normal ShopDetail. For a merged group, the shop name and the
// registrant line appear once at the top, then every registrant's own
// record (memo, status, AI judgement, and — for the user's own record
// only — edit / delete / place actions) is shown in its own section.
// Actions always target that one record: editing or deleting your own
// record never touches a friend's record of the same shop.
export function ShopGroupDetail({ group, persist, onClose }: { group: ShopGroup; persist: ShopPersist; onClose: () => void }) {
  const detailRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    detailRef.current?.scrollIntoView({ behavior: "auto", block: "start" });
  }, [group.key]);

  if (!isGrouped(group)) {
    const shop = group.representative;
    return <ShopDetail shop={shop} isOwn={shop.ownerName === null} persist={persist} onClose={onClose} />;
  }

  const names = registrantNames(group);
  return (
    <div ref={detailRef} className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4 shadow-sm">
      <div className="flex items-start justify-between gap-2">
        <h3 className="font-display text-xl font-semibold leading-snug">{group.representative.name}</h3>
        <button type="button" onClick={onClose} aria-label="詳細を閉じる" className="rounded-full border border-[var(--border)] p-1.5">
          <IconClose size={16} />
        </button>
      </div>
      <p className="mt-1 text-sm text-[var(--dim)]">{names.join("と")}が同じ店を登録しています。感想や状態は登録した人ごとに分かれています。</p>
      <div className="mt-3 space-y-4">
        {group.shops.map((s) => (
          <section key={`${s.ownerId}:${s.id}`} className="border-t border-[var(--border)] pt-3">
            <h4 className="mb-2 flex items-center gap-2 text-sm font-semibold">
              <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ backgroundColor: statusColor(s) }} aria-hidden="true" />
              {s.ownerName === null ? "自分の記録" : `${s.ownerName}さんの記録`}
              {s.ownerName !== null && <span className="text-xs font-normal text-[var(--dim)]">（読み取り専用）</span>}
            </h4>
            <ShopDetail shop={s} isOwn={s.ownerName === null} persist={persist} onClose={onClose} embedded />
          </section>
        ))}
      </div>
    </div>
  );
}

// ---------- sheet wrapper ----------

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/40 sm:items-center" role="dialog" aria-modal="true" aria-label={title}>
      <div className="max-h-[88vh] w-full max-w-lg overflow-y-auto rounded-t-2xl bg-[var(--bg)] p-4 pb-safe sm:rounded-2xl">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-display text-lg font-semibold">{title}</h2>
          <button type="button" onClick={onClose} aria-label="閉じる" className="rounded-full border border-[var(--border)] bg-[var(--surface)] p-1.5">
            <IconClose size={16} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
