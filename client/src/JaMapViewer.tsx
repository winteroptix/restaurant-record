// Japanese-label map viewer.
//
// The SDK's MapViewer offers no way to request Japanese basemap
// labels, while the underlying runtime's mountMap accepts a
// `locale` option. This component mirrors the SDK MapViewer's
// mount discipline exactly — the map mounts from this component's
// own container on first render, callbacks are read through a ref
// so they stay current without remounting, and the mount re-runs
// only when a place's label/coordinate, overlays, baseStyle,
// center or zoom changes — with one difference: the mount passes
// `locale: "ja"`, so place names, roads, and other basemap text
// render in Japanese instead of the runtime's English default.
// The political view is deliberately left unset so the runtime
// resolves it for each reader. When the map cannot run,
// onUnavailable fires and the caller shows its place list instead.
//
// Side-effect import: loads the bundled Meta map runtime
// (globalThis.HatchMaps) and its stylesheet.
import "@hatch/space-sdk/map";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";

export interface JaMapPlace {
  label: string;
  lat: number;
  lng: number;
}

interface HatchMapHandle {
  destroy(): void;
  selectPlace(index: number | null): void;
}

interface HatchMapOptions {
  clientId: string;
  places: JaMapPlace[];
  overlays?: unknown[];
  baseStyle: "light" | "dark" | "grayscale";
  // Basemap label language (an IETF tag). The runtime forwards it
  // to the style/tile requests as their `language` parameter.
  locale?: string;
  center?: { lat: number; lng: number };
  zoom?: number;
  marker?: (
    place: JaMapPlace,
    index: number,
    selected: boolean,
  ) => string | HTMLElement;
  tooltip?: (feature: unknown) => string;
  onSelectPlace?: (index: number | null) => void;
  onFatalError?: () => void;
}

interface HatchMapsRuntime {
  isMetaMapSupported(): { supported: boolean };
  mountMap(
    container: HTMLElement,
    options: HatchMapOptions,
  ): HatchMapHandle;
}

function hatchMapsRuntime(): HatchMapsRuntime | undefined {
  return (globalThis as unknown as { HatchMaps?: HatchMapsRuntime })
    .HatchMaps;
}

const EMPTY_CENTER = { lat: 20, lng: 0 };
const EMPTY_ZOOM = 1.5;

export interface JaMapViewerProps {
  places?: JaMapPlace[];
  overlays?: unknown[];
  baseStyle?: "light" | "dark" | "grayscale";
  center?: { lat: number; lng: number };
  zoom?: number;
  marker?: (place: JaMapPlace, index: number, selected: boolean) => string | HTMLElement;
  tooltip?: (feature: unknown) => string;
  onSelectPlace?: (index: number | null) => void;
  selectedIndex?: number | null;
  onUnavailable: () => void;
  className?: string;
  style?: CSSProperties;
}

export function JaMapViewer(props: JaMapViewerProps) {
  const {
    places = [],
    overlays,
    baseStyle = "light",
    center,
    zoom,
    selectedIndex = null,
  } = props;
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const handleRef = useRef<HatchMapHandle | null>(null);
  // Callbacks change identity every render; reading them through a
  // ref keeps them current without remounting the map.
  const callbacks = useRef(props);
  callbacks.current = props;
  const selectedRef = useRef(selectedIndex);
  selectedRef.current = selectedIndex;
  const empty = places.length === 0;
  // Pages pass their own rows as places, so only the fields the map
  // draws count. Overlays can carry megabytes of geometry, so their
  // key is computed once per overlays value rather than on every
  // render (same discipline as the SDK MapViewer).
  const overlaysKey = useMemo(
    () => JSON.stringify(overlays ?? null),
    [overlays],
  );
  const placesKey = JSON.stringify(
    places.map((p) => [p.label, p.lat, p.lng]),
  );
  const optionsKey = JSON.stringify([
    baseStyle,
    center ?? null,
    zoom ?? null,
    Boolean(props.marker),
    Boolean(props.tooltip),
  ]);
  const dataKey = `${placesKey}\n${optionsKey}\n${overlaysKey}`;

  useEffect(() => {
    if (!container) return;
    let cancelled = false;
    let failed = false;
    let mounted: HatchMapHandle | null = null;
    // A failed map keeps its handle object, and selecting on it
    // throws inside the control; drop the handle and destroy
    // outside the control's own error handling (same pattern as
    // the SDK MapViewer).
    const unavailable = () => {
      if (cancelled || failed) return;
      failed = true;
      const dead = mounted;
      mounted = null;
      if (handleRef.current === dead) handleRef.current = null;
      if (dead) window.setTimeout(() => dead.destroy(), 0);
      callbacks.current.onUnavailable();
    };
    const maps = hatchMapsRuntime();
    if (!maps || !maps.isMetaMapSupported().supported) {
      unavailable();
      return;
    }
    const markerFn = callbacks.current.marker;
    const tooltipFn = callbacks.current.tooltip;
    try {
      mounted = maps.mountMap(container, {
        clientId: "artifact_web",
        places,
        overlays,
        baseStyle,
        locale: "ja",
        center: center ?? (empty ? EMPTY_CENTER : undefined),
        zoom: zoom ?? (empty && !center ? EMPTY_ZOOM : undefined),
        marker: markerFn
          ? (place, index, isSelected) =>
              callbacks.current.marker?.(place, index, isSelected) ?? ""
          : undefined,
        tooltip: tooltipFn
          ? (feature) => callbacks.current.tooltip?.(feature) ?? ""
          : undefined,
        // Without the page's callback, a click puts back the page's
        // selection, so the highlight stays the one selectedIndex
        // names.
        onSelectPlace: (index) => {
          const cb = callbacks.current.onSelectPlace;
          if (cb) cb(index);
          else handleRef.current?.selectPlace(selectedRef.current);
        },
        onFatalError: unavailable,
      });
    } catch {
      unavailable();
      return;
    }
    if (failed) {
      mounted.destroy();
      mounted = null;
      return;
    }
    handleRef.current = mounted;
    mounted.selectPlace(selectedRef.current);
    return () => {
      cancelled = true;
      mounted?.destroy();
      if (handleRef.current === mounted) handleRef.current = null;
    };
    // dataKey stands for every input the mount reads (places' drawn
    // fields + overlays + baseStyle/center/zoom + marker/tooltip
    // presence); callbacks and selection go via refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [container, dataKey]);

  useEffect(() => {
    handleRef.current?.selectPlace(selectedIndex);
  }, [selectedIndex]);

  return <div ref={setContainer} className={props.className} style={props.style} />;
}
