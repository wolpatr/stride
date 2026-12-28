/**
 * Concrete Leaflet implementation of the {@link MapProvider} seam. Registered
 * during bootstrap so Activity and Home surfaces can render GPS tracks and the
 * heatmap can render route density. Kept behind the seam so minimal builds can
 * omit Leaflet entirely.
 *
 * The pure {@link toLatLngs}, {@link boundsOf} and {@link toHeatLatLngs} helpers
 * are exported so the seam → Leaflet data translation can be unit-tested without
 * a real map.
 */
import leaflet, {
  circleMarker,
  divIcon,
  map as createMap,
  marker as createMarker,
  polyline,
  tileLayer,
  Util,
  type CircleMarker,
  type HeatLatLngTuple,
  type HeatLayer,
  type Layer,
  type Map as LeafletMap,
  type Marker as LeafletMarker,
} from 'leaflet'
// Leaflet.heat attaches `heatLayer` to the global `L` that Leaflet's bundle defines, so it is imported after Leaflet
// and called through Leaflet's default export, the same live object.
import 'leaflet.heat'
import 'leaflet/dist/leaflet.css'

import type {
  GeoPoint,
  HeatmapInstance,
  HeatmapRenderOptions,
  HeatPoint,
  MapActivityMarker,
  MapInstance,
  MapProvider,
  MapRenderOptions,
  MapReplayPositionOptions,
  MapReplayRoute,
  MapTrack,
} from '@/composables/useMapProvider'

import { DEFAULT_MAP_CONFIG } from '@/features/config/defaults'
import { themeColor } from '@/lib/themeColor'

/** A latitude/longitude pair in Leaflet's expected `[lat, lng]` order. */
export type LatLngTuple = [number, number]

/** Tile-server configuration for the Leaflet provider. */
export interface LeafletMapProviderConfig {
  /** Tile URL template (supports Leaflet's `{s}`, `{z}`, `{x}`, `{y}`). */
  tileUrl?: string
  /** Attribution HTML shown in the map corner. */
  attribution?: string
  /** Maximum zoom level offered by the tile server. */
  maxZoom?: number
  /** Polyline colour for the rendered track. */
  trackColor?: string
}

const DEFAULT_MAX_ZOOM = 19
/** Brand teal track colour, from the `--color-brand` design token. */
const DEFAULT_TRACK_COLOR = themeColor('--color-brand')
/** Start-marker fill — the `--color-goal` design token (green). */
const START_MARKER_COLOR = themeColor('--color-goal')
/** Finish-marker fill — the `--color-hr` design token (red). */
const FINISH_MARKER_COLOR = themeColor('--color-hr')
/** Heatmap colour ramp, from rarely to most visited, built from the design tokens. */
const HEAT_GRADIENT = {
  0.2: themeColor('--color-info'),
  0.5: themeColor('--color-brand'),
  0.8: themeColor('--color-effort'),
  1: themeColor('--color-hr'),
}
/** Radius of the solid part of a heatmap dot, in cells. */
const HEAT_RADIUS_CELLS = 1
/**
 * Width of the blur around a heatmap dot, in cells. Leaflet.heat adds up the points that fall in one square of half the
 * radius and blur together; the two make two cells, so that square is one cell and each cell keeps its own weight.
 */
const HEAT_BLUR_CELLS = 1

/** A heat layer with the pending redraw Leaflet.heat keeps on it and does not cancel when it is removed. */
type RedrawingHeatLayer = HeatLayer & { _frame?: number | null }

/**
 * Converts seam {@link GeoPoint}s to Leaflet `[lat, lng]` tuples.
 *
 * @param points - Coordinates to convert.
 * @returns Tuples in Leaflet order.
 */
export function toLatLngs(points: readonly GeoPoint[]): LatLngTuple[] {
  return points.map((point) => [point.lat, point.lng])
}

/**
 * Computes the bounding box covering a track's points and markers.
 *
 * @param track - The track to bound.
 * @returns `[[south, west], [north, east]]`, or `null` when the track is empty.
 */
export function boundsOf(track: MapTrack): [LatLngTuple, LatLngTuple] | null {
  const points = [...track.points]
  if (track.start) {
    points.push(track.start)
  }
  if (track.finish) {
    points.push(track.finish)
  }
  const first = points[0]
  if (!first) {
    return null
  }

  let south = first.lat
  let north = first.lat
  let west = first.lng
  let east = first.lng
  for (const point of points) {
    south = Math.min(south, point.lat)
    north = Math.max(north, point.lat)
    west = Math.min(west, point.lng)
    east = Math.max(east, point.lng)
  }

  return [
    [south, west],
    [north, east],
  ]
}

/**
 * Converts seam {@link HeatPoint}s to Leaflet.heat `[lat, lng, intensity]` tuples.
 *
 * @param points - Weighted points to convert.
 * @returns Tuples in Leaflet.heat order.
 */
export function toHeatLatLngs(points: readonly HeatPoint[]): HeatLatLngTuple[] {
  return points.map((point) => [point.lat, point.lng, point.weight])
}

/**
 * Builds a circular emphasis marker with a white border and coloured fill,
 * used for the start (green) and finish (red) points.
 *
 * @param point - The marker location.
 * @param color - The fill colour.
 * @returns A Leaflet circle-marker layer.
 */
function emphasisMarker(point: GeoPoint, color: string): Layer {
  return circleMarker([point.lat, point.lng], {
    radius: 7,
    color: '#ffffff',
    weight: 3,
    fillColor: color,
    fillOpacity: 1,
  })
}

/**
 * Creates a Leaflet-backed map provider.
 *
 * @param config - Optional tile-server overrides; defaults to OpenStreetMap.
 * @returns A {@link MapProvider} ready to register via `setMapProvider`.
 */
export function createLeafletMapProvider(config: LeafletMapProviderConfig = {}): MapProvider {
  const tileUrl = config.tileUrl ?? DEFAULT_MAP_CONFIG.tileUrl
  const attribution = config.attribution ?? DEFAULT_MAP_CONFIG.attribution
  const maxZoom = config.maxZoom ?? DEFAULT_MAX_ZOOM
  const trackColor = config.trackColor ?? DEFAULT_TRACK_COLOR

  /**
   * Creates a map with the configured tile layer.
   *
   * @param target - Element the map is mounted into.
   * @param interactive - Whether the map responds to pan and zoom.
   * @returns The Leaflet map.
   */
  const baseMap = (target: HTMLElement, interactive: boolean): LeafletMap => {
    const map = createMap(target, {
      attributionControl: true,
      zoomControl: interactive,
      dragging: interactive,
      scrollWheelZoom: interactive,
      keyboard: interactive,
    })

    // The page sends no Referer; tile servers such as OpenStreetMap require one, so the tile images set their own.
    tileLayer(tileUrl, {
      attribution,
      maxZoom,
      referrerPolicy: 'strict-origin-when-cross-origin',
    }).addTo(map)
    return map
  }

  return {
    name: 'leaflet',
    mount(target: HTMLElement, options: MapRenderOptions): MapInstance {
      const interactive = options.interactive ?? true
      const map = baseMap(target, interactive)

      let overlays: Layer[] = []
      let baseRoute: ReturnType<typeof polyline> | null = null
      const remainingReplayLayers: ReturnType<typeof polyline>[] = []
      const travelledReplayLayers: ReturnType<typeof polyline>[] = []
      let replayMarker: CircleMarker | null = null
      let currentReplayRoute: MapReplayRoute | null = null
      let baseRouteReplayHidden: boolean | null = null
      let currentTrack: MapTrack = options.track
      let currentMarkers: readonly MapActivityMarker[] = options.markers ?? []
      let onSelectMarker = options.onSelectMarker
      let activityMarkerLayers: LeafletMarker[] = []
      const remainingReplayStyle = { color: trackColor, weight: 4, opacity: 0.35 }
      const travelledReplayStyle = { color: trackColor, weight: 6 }

      /** Clears marker layers from the map. */
      const clearActivityMarkers = (): void => {
        for (const layer of activityMarkerLayers) {
          map.removeLayer(layer)
        }
        activityMarkerLayers = []
      }

      /** Draws accessible activity buttons at the overview marker positions. */
      const drawActivityMarkers = (): void => {
        clearActivityMarkers()
        for (const item of currentMarkers) {
          const element = document.createElement('button')
          element.type = 'button'
          element.className = `stride-map-activity-marker${item.selected ? ' stride-map-activity-marker--selected' : ''}`
          element.setAttribute('aria-label', item.label)
          element.setAttribute('title', item.label)
          element.setAttribute('aria-pressed', item.selected ? 'true' : 'false')
          element.addEventListener('click', (event) => {
            event.stopPropagation()
            onSelectMarker?.(item.id)
          })
          const markerOptions = {
            icon: divIcon({
              className: 'stride-leaflet-activity-marker',
              html: element,
              iconSize: [44, 44] as [number, number],
              iconAnchor: [22, 22] as [number, number],
            }),
            keyboard: false,
            title: item.label,
            alt: item.label,
            riseOnHover: true,
          }
          const layer = createMarker([item.point.lat, item.point.lng], markerOptions).addTo(map)
          activityMarkerLayers.push(layer)
        }
      }

      /** Whether two marker lists carry the same identity, position, label and selection. */
      const sameMarkers = (
        left: readonly MapActivityMarker[],
        right: readonly MapActivityMarker[],
      ): boolean =>
        left.length === right.length &&
        left.every(
          (marker, index) =>
            marker.id === right[index]?.id &&
            marker.point.lat === right[index]?.point.lat &&
            marker.point.lng === right[index]?.point.lng &&
            marker.label === right[index]?.label &&
            Boolean(marker.selected) === Boolean(right[index]?.selected),
        )

      /** Re-fits the viewport to a track, else the overview markers, or the world when empty. */
      const fit = (track: MapTrack): void => {
        let bounds = boundsOf(track)
        if (!bounds && currentMarkers.length > 0) {
          let south = currentMarkers[0]!.point.lat
          let north = south
          let west = currentMarkers[0]!.point.lng
          let east = west
          for (const marker of currentMarkers) {
            south = Math.min(south, marker.point.lat)
            north = Math.max(north, marker.point.lat)
            west = Math.min(west, marker.point.lng)
            east = Math.max(east, marker.point.lng)
          }
          bounds = [
            [south, west],
            [north, east],
          ]
        }
        if (bounds) {
          map.fitBounds(bounds, { padding: [24, 24] })
        } else {
          map.setView([0, 0], 2)
        }
      }

      /** Whether two tracks carry the same points and endpoint markers. */
      const sameTrack = (a: MapTrack, b: MapTrack): boolean => {
        const samePoint = (left?: GeoPoint, right?: GeoPoint): boolean =>
          left === right || (!!left && !!right && left.lat === right.lat && left.lng === right.lng)
        if (
          a.points.length !== b.points.length ||
          !samePoint(a.start, b.start) ||
          !samePoint(a.finish, b.finish)
        ) {
          return false
        }
        for (let index = 0; index < a.points.length; index += 1) {
          const left = a.points[index]!
          const right = b.points[index]!
          if (left.lat !== right.lat || left.lng !== right.lng) {
            return false
          }
        }
        return true
      }

      /** Reuses polyline layers to draw contiguous replay runs, adding or removing only as needed. */
      const syncReplayLayers = (
        layers: ReturnType<typeof polyline>[],
        runs: readonly GeoPoint[][],
        style: { color: string; weight: number; opacity?: number },
      ): void => {
        const drawable = runs.filter((run) => run.length >= 2)
        while (layers.length > drawable.length) {
          const layer = layers.pop()
          if (layer) {
            map.removeLayer(layer)
          }
        }
        drawable.forEach((run, index) => {
          const latLngs = toLatLngs(run)
          const existing = layers[index]
          if (existing) {
            existing.setLatLngs(latLngs)
          } else {
            layers.push(polyline(latLngs, style).addTo(map))
          }
        })
      }

      /** Draws the replay travelled/remaining lines on top of the base route. */
      const drawReplayRoute = (): void => {
        const replayActive = currentReplayRoute !== null
        if (baseRoute && baseRouteReplayHidden !== replayActive) {
          baseRoute.setStyle({ opacity: replayActive ? 0 : 1 })
          baseRouteReplayHidden = replayActive
        }
        syncReplayLayers(
          remainingReplayLayers,
          currentReplayRoute?.remaining ?? [],
          remainingReplayStyle,
        )
        syncReplayLayers(
          travelledReplayLayers,
          currentReplayRoute?.travelled ?? [],
          travelledReplayStyle,
        )
        for (const layer of travelledReplayLayers) {
          layer.bringToFront()
        }
      }

      const draw = (track: MapTrack): void => {
        currentTrack = track
        for (const layer of overlays) {
          map.removeLayer(layer)
        }
        overlays = []
        baseRoute = null
        baseRouteReplayHidden = null

        const linePoints = toLatLngs(track.points)
        if (linePoints.length > 0) {
          baseRoute = polyline(linePoints, { color: trackColor, weight: 4 }).addTo(map)
          overlays.push(baseRoute)
        }
        if (track.start) {
          overlays.push(emphasisMarker(track.start, START_MARKER_COLOR).addTo(map))
        }
        if (track.finish) {
          overlays.push(emphasisMarker(track.finish, FINISH_MARKER_COLOR).addTo(map))
        }
        drawReplayRoute()
        drawActivityMarkers()

        fit(track)
      }

      draw(options.track)

      return {
        update(next: MapRenderOptions): void {
          const nextMarkers = next.markers ?? []
          const markersChanged = !sameMarkers(currentMarkers, nextMarkers)
          currentMarkers = nextMarkers
          onSelectMarker = next.onSelectMarker
          if (!sameTrack(next.track, currentTrack)) {
            draw(next.track)
          } else if (markersChanged) {
            drawActivityMarkers()
            if (currentTrack.points.length === 0) {
              fit(currentTrack)
            }
          }
        },
        recenter(): void {
          fit(currentTrack)
        },
        setReplayRoute(route: MapReplayRoute | null): void {
          currentReplayRoute = route
          drawReplayRoute()
        },
        setReplayPosition(
          point: GeoPoint | null,
          positionOptions?: MapReplayPositionOptions,
        ): void {
          if (!point) {
            if (replayMarker) {
              map.removeLayer(replayMarker)
              replayMarker = null
            }
            return
          }
          if (replayMarker) {
            replayMarker.setLatLng([point.lat, point.lng])
          } else {
            replayMarker = circleMarker([point.lat, point.lng], {
              radius: 8,
              color: '#ffffff',
              weight: 3,
              fillColor: trackColor,
              fillOpacity: 1,
            }).addTo(map)
          }
          if (positionOptions?.follow) {
            map.panTo([point.lat, point.lng], { animate: Boolean(positionOptions.animate) })
          }
        },
        destroy(): void {
          clearActivityMarkers()
          map.remove()
        },
      }
    },
    mountHeatmap(target: HTMLElement, options: HeatmapRenderOptions): HeatmapInstance {
      const map = baseMap(target, true)
      map.setView([0, 0], 2)
      // Leaflet.heat halves every weight for each zoom below `maxZoom`. The weights already belong to the zoom shown, so
      // the lowest zoom leaves them as they are.
      const heat: RedrawingHeatLayer = leaflet
        .heatLayer([], { max: 1, maxZoom: 0, gradient: HEAT_GRADIENT })
        .addTo(map)

      /** Reports the visible viewport to the caller. */
      const emitViewport = (): void => {
        const bounds = map.getBounds()
        options.onViewportChange({
          zoom: map.getZoom(),
          west: bounds.getWest(),
          south: bounds.getSouth(),
          east: bounds.getEast(),
          north: bounds.getNorth(),
        })
      }

      /**
       * Brings the map back to the main copy of the world, the only one with heat, when its centre has left it, and
       * reports the viewport otherwise: bringing it back ends in another `moveend`.
       */
      const settle = (): void => {
        const centre = map.getCenter()
        if (Math.abs(centre.lng) <= 180) {
          emitViewport()
        } else {
          map.setView(centre.wrap(), map.getZoom(), { animate: false })
        }
      }

      // Leaflet fires `moveend` after a zoom too, once the gesture has finished.
      map.on('moveend', settle)
      emitViewport()

      return {
        setPoints(points: HeatPoint[], cellSizePx: number): void {
          heat.setOptions({
            radius: cellSizePx * HEAT_RADIUS_CELLS,
            blur: cellSizePx * HEAT_BLUR_CELLS,
          })
          heat.setLatLngs(toHeatLatLngs(points))
        },
        fitBounds(bounds: [[number, number], [number, number]]): void {
          map.fitBounds(bounds, { padding: [24, 24] })
        },
        destroy(): void {
          if (heat._frame) {
            Util.cancelAnimFrame(heat._frame)
          }
          map.remove()
        },
      }
    },
  }
}
