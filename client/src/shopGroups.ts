// Display-only grouping of shop records.
//
// The underlying Firestore documents stay per-person: users/{userId}/shops
// keeps one document per registrant, each with that person's own memo,
// visited/want status and AI judgement. This module only merges records
// that refer to the same real-world shop so the list and the map can show
// one card / one pin per shop, with every registrant's record kept
// separate inside it.
//
// Two records are the same shop when:
//  - both carry a googlePlaceId and the ids are equal, or
//  - (fallback, when at least one record has no place id) the names
//    match and the coordinates are close (within PROXIMITY_M), or,
//    when neither record has coordinates, the names match and the
//    addresses agree (both missing counts as agreeing — this mirrors
//    the import de-duplication rule).
// Records whose place ids differ are never merged, even if the name and
// coordinates look close: different place ids mean different shops.

import type { FShop } from "./shopTypes";

export interface ShopGroup {
  // Stable key for selection state. Derived from the representative
  // record, so it survives re-grouping as long as that record exists.
  key: string;
  // Every record in the group, in input order.
  shops: FShop[];
  // The record whose shared facts (name, address, photo, ratings…)
  // stand for the group: the user's own record when present, else the
  // record carrying the most place data, else the first record.
  representative: FShop;
  // First record with coordinates, for the map pin (may be the
  // representative). Null when no record in the group has coordinates.
  pinShop: FShop | null;
}

const PROXIMITY_M = 150;

export const shopKey = (s: FShop) => `${s.ownerId}:${s.id}`;

function haversineM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function normalizeName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, "");
}

function sameShop(a: FShop, b: FShop): boolean {
  if (a.googlePlaceId && b.googlePlaceId) return a.googlePlaceId === b.googlePlaceId;
  if (normalizeName(a.name) !== normalizeName(b.name)) return false;
  if (a.lat !== null && a.lng !== null && b.lat !== null && b.lng !== null) {
    return haversineM(a.lat, a.lng, b.lat, b.lng) <= PROXIMITY_M;
  }
  if ((a.lat === null || a.lng === null) && (b.lat === null || b.lng === null)) {
    // Neither side can be located: fall back to the address.
    return (a.address ?? "") === (b.address ?? "");
  }
  // Only one side has coordinates: not enough evidence to merge.
  return false;
}

function placeRichness(s: FShop): number {
  let n = 0;
  if (s.googlePlaceId) n++;
  if (s.address) n++;
  if (s.lat !== null && s.lng !== null) n++;
  if (s.photoUrl) n++;
  if (s.openingHours) n++;
  return n;
}

function pickRepresentative(shops: FShop[]): FShop {
  let best = shops[0] as FShop;
  for (const s of shops) {
    const sOwn = s.ownerName === null ? 1 : 0;
    const bestOwn = best.ownerName === null ? 1 : 0;
    if (sOwn !== bestOwn) { if (sOwn > bestOwn) best = s; continue; }
    if (placeRichness(s) > placeRichness(best)) best = s;
  }
  return best;
}

export function groupShops(shops: FShop[]): ShopGroup[] {
  const groups: FShop[][] = [];
  for (const shop of shops) {
    const found = groups.find((members) => members.some((m) => sameShop(m, shop)));
    if (found) found.push(shop);
    else groups.push([shop]);
  }
  return groups.map((members) => {
    const representative = pickRepresentative(members);
    return {
      key: `grp:${shopKey(representative)}`,
      shops: members,
      representative,
      pinShop: members.find((m) => m.lat !== null && m.lng !== null) ?? null,
    };
  });
}

// "自分と○○さんが登録" — one entry per distinct registrant, own
// record first (groups are built in that spirit already, but sort
// defensively so the label is stable).
export function registrantNames(group: ShopGroup): string[] {
  const names: string[] = [];
  const sorted = [...group.shops].sort((a, b) => (a.ownerName === null ? 0 : 1) - (b.ownerName === null ? 0 : 1));
  for (const s of sorted) {
    const label = s.ownerName === null ? "自分" : `${s.ownerName}さん`;
    if (!names.includes(label)) names.push(label);
  }
  return names;
}

export function registrantLabel(group: ShopGroup): string {
  return `${registrantNames(group).join("と")}が登録`;
}

export function isGrouped(group: ShopGroup): boolean {
  return group.shops.length > 1;
}
