// Shop record as stored in Firestore: users/{userId}/shops/{shopId}.
// ownerName null means the signed-in user's own record; a name means the
// shop came from a followed friend's Firestore collection (read-only here).
export interface FShop {
  id: string;
  ownerId: string;
  ownerName: string | null;
  name: string;
  memo: string;
  status: "visited" | "want";
  aiLevel: number | null;
  aiReason: string | null;
  // The owner's own recommendation level (1–5), set from the edit
  // form after checking the AI judgement. When present it wins over
  // aiLevel everywhere the level is shown or sorted by; null means
  // "follow the AI judgement". AI (re-)judging never touches this.
  userLevel: number | null;
  address: string | null;
  lat: number | null;
  lng: number | null;
  category: string | null;
  openingHours: string | null;
  osmRef: string | null;
  photoUrl: string | null;
  createdAt: string;
  // General shop facts the AI processor attaches when it identifies
  // the shop (written directly to Firestore by the chat-side Muse).
  // All are optional: older shops simply have nulls and the detail
  // view hides the rows that are missing.
  phone: string | null;
  website: string | null;
  nearestStation: string | null;
  priceRange: string | null;
  regularHoliday: string | null;
  description: string | null;
  // External ratings the AI processor attaches (written directly to
  // Firestore). googleRating is e.g. 3.9 with googleRatingCount the
  // number of reviews; tabelogScore is e.g. 3.5 and tabelogUrl links
  // to the shop's Tabelog page when known.
  googleRating: number | null;
  googleRatingCount: number | null;
  tabelogScore: number | null;
  tabelogUrl: string | null;
  // Google Places place_id for the shop, when the AI processor found
  // one. Used to build an exact directions link (destination_place_id)
  // so Google Maps resolves this shop rather than whatever business
  // happens to sit at the same coordinates.
  googlePlaceId: string | null;
}

export interface PlaceCandidate {
  osmRef: string;
  name: string;
  address: string | null;
  lat: number;
  lng: number;
  category: string | null;
  distanceM: number | null;
}

// A shop registration request, stored in the top-level Firestore
// collection ai_requests/{requestId}. This is now the only way to
// register a shop: the space only writes the request (state
// "pending"); the user's Muse picks it up from the chat side,
// identifies the real shop (using the name, area hint, attached
// location and photo as clues), writes the resulting shop into
// users/{userId}/shops, and flips state to "done" (or "not_found"
// when the shop cannot be found, or "ambiguous" when several
// candidates match and the user needs to confirm which one).
// An outing-pickup request, stored in the top-level Firestore
// collection pick_requests/{requestId}. Creating a pickup works like
// shop registration: the space only writes the request (state
// "pending") and does no place search itself; the user's Muse picks
// it up from the chat side, resolves the area text to real
// coordinates, finds real shops (Google Places etc.), writes the
// finished board into picks/{pickId} (with a shops array), and flips
// this request's state to "done" (setting pickId) or "not_found"
// (with resultNote explaining why).
export interface PickRequest {
  id: string;
  userId: string;
  displayName: string;
  area: string;
  genre: string;
  condition: string;
  durationHours: number;
  state: string;
  resultNote: string | null;
  pickId: string | null;
  createdAt: string;
  // userIds of followed friends this pickup is shared with. Empty
  // means shared with nobody (owner only). Written into the request
  // document so the chat-side processor copies it onto the finished
  // picks/{pickId} board.
  sharedWith: string[];
}

export interface AiShopRequest {
  id: string;
  userId: string;
  displayName: string;
  name: string;
  areaHint: string;
  status: "visited" | "want";
  memo: string;
  photoUrl: string | null;
  lat: number | null;
  lng: number | null;
  state: string;
  resultNote: string | null;
  createdAt: string;
}

// One shop in a finished nearby search (v1.2.18). The chat-side AI
// processor writes these into the same ai_requests document that
// carried the request (kind:"nearby"), as a `results` array, after
// finding real shops around the requested point via Google Places
// and web search. openState is judged at processing time; closeTime
// is the closing time as written (e.g. "23:00") when the shop is
// open, otherwise null. Fields the processor could not confirm are
// null — the UI hides them instead of guessing.
export interface NearbyResult {
  name: string;
  address: string | null;
  lat: number;
  lng: number;
  distanceM: number;
  category: string | null;
  cuisine: string | null;
  googleRating: number | null;
  googleRatingCount: number | null;
  openingHours: string | null;
  openState: "open" | "closed" | "unknown";
  closeTime: string | null;
  phone: string | null;
  website: string | null;
}

// A nearby-search request, stored in ai_requests with kind:"nearby"
// (v1.2.18). The space only writes the request (state "pending");
// the user's Muse searches real shops around (lat, lng) and
// writes the outcome back into the same document: state "done" with
// a results array, or "not_found" with resultNote. Unlike shop
// registration requests, a finished nearby request is kept — its
// document is the result itself. Since v1.2.21 the request carries
// a free-text keyword instead of the old fixed genre (category):
// documents written before that have no keyword field (null here).
export interface NearbyRequest {
  id: string;
  userId: string;
  displayName: string;
  lat: number;
  lng: number;
  radiusM: number;
  keyword: string | null;
  state: string;
  resultNote: string | null;
  results: NearbyResult[] | null;
  createdAt: string;
}
