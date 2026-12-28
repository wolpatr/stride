/**
 * Concrete MapLibre GL JS implementation of the {@link MapProvider} seam. The
 * activity detail map renders the route casing, brand line, optional metric
 * gradient, direction chevrons, start/finish and split markers through it.
 * Heatmaps keep the Leaflet fallback, delegated here so every provider still
 * fulfils the seam contract.
 */
import {
  AttributionControl,
  Map as MapLibreMap,
  Marker,
  NavigationControl,
  Popup,
  setWorkerUrl,
  type GeoJSONSource,
  type StyleImageSource,
} from 'maplibre-gl'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import 'maplibre-gl/dist/maplibre-gl.css'
import './maplibreMapProvider.css'

import type {
  GeoPoint,
  HeatmapInstance,
  HeatmapRenderOptions,
  MapActivityRoute,
  MapInstance,
  MapProvider,
  MapRenderOptions,
  MapReplayPositionOptions,
  MapReplayRoute,
  MapSplit,
} from '@/composables/useMapProvider'

import { DEFAULT_MAP_CONFIG } from '@/features/config/defaults'
import { themeColor } from '@/lib/themeColor'

import { createLeafletMapProvider } from './leafletMapProvider'
import {
  boundsOfMarkers,
  boundsOfRoute,
  buildGradientColorExpression,
  buildGradientLineFeatures,
  buildReplayLayers,
  buildReplayLineFeatures,
  buildRouteLayers,
  buildRouteLineFeatures,
  CHEVRON_IMAGE_ID,
  isPointOnRoute,
  nearestSampleIndex,
  REPLAY_LAYER_IDS,
  REPLAY_SOURCE_IDS,
  ROUTE_LAYER_IDS,
  ROUTE_SOURCE_IDS,
  toMapLibreBounds,
} from './maplibreRoute'

/** Configuration of the MapLibre provider. */
export interface MapLibreMapProviderConfig {
  /** External vector style URL (e.g. OpenFreeMap Liberty). */
  styleUrl?: string
  /** Attribution HTML required by the vector style provider. */
  attribution?: string
  /** Polyline colour for the rendered base track. */
  trackColor?: string
  /** Raster tile URL used only when this provider delegates heatmap rendering to Leaflet. */
  tileUrl?: string
  /** Raster attribution used only for the delegated heatmap. */
  tileAttribution?: string
  /** Maximum zoom for the delegated heatmap. */
  maxZoom?: number
}

/** Colour of the contrast casing under the route line. */
const ROUTE_CASING_COLOR = themeColor('--color-brand-mid')
/** Size of the route chevron symbol image, in pixels. */
const CHEVRON_SIZE = 24

/** Creates the chevron arrow image added to the MapLibre style. */
function createChevronImage(): StyleImageSource {
  const canvas = document.createElement('canvas')
  canvas.width = CHEVRON_SIZE
  canvas.height = CHEVRON_SIZE
  const context = canvas.getContext('2d')
  if (context) {
    context.clearRect(0, 0, CHEVRON_SIZE, CHEVRON_SIZE)
    context.strokeStyle = themeColor('--color-brand-light')
    context.lineWidth = 3
    context.lineCap = 'round'
    context.lineJoin = 'round'
    context.beginPath()
    context.moveTo(7, 5)
    context.lineTo(16, 12)
    context.lineTo(7, 19)
    context.stroke()
  }
  const fallback = new Uint8ClampedArray(CHEVRON_SIZE * CHEVRON_SIZE * 4)
  return (
    context?.getImageData(0, 0, CHEVRON_SIZE, CHEVRON_SIZE) ?? {
      width: CHEVRON_SIZE,
      height: CHEVRON_SIZE,
      data: fallback,
    }
  )
}

/** Whether a MapLibre error event came from a source or tile request rather than the style. */
function isSourceErrorEvent(event: unknown): boolean {
  if (typeof event !== 'object' || event === null) {
    return false
  }
  const { sourceId, tile } = event as { sourceId?: unknown; tile?: unknown }
  return sourceId !== undefined || tile !== undefined
}

/** Builds a small DOM marker element with a class and accessible label. */
function markerElement(className: string, label?: string): HTMLElement {
  const element = document.createElement('div')
  element.className = className
  if (label) {
    element.setAttribute('aria-label', label)
    element.setAttribute('title', label)
  }
  return element
}

/**
 * Creates a MapLibre-backed map provider.
 *
 * @param config - Optional style, attribution and colour overrides.
 * @returns A {@link MapProvider} ready to register via `setMapProvider`.
 */
export function createMapLibreMapProvider(config: MapLibreMapProviderConfig = {}): MapProvider {
  const styleUrl = config.styleUrl ?? DEFAULT_MAP_CONFIG.styleUrl
  const attribution = config.attribution ?? DEFAULT_MAP_CONFIG.styleAttribution
  const trackColor = config.trackColor ?? themeColor('--color-brand')
  const leaflet = createLeafletMapProvider({
    tileUrl: config.tileUrl,
    attribution: config.tileAttribution,
    maxZoom: config.maxZoom,
  })

  return {
    name: 'maplibre',
    mount(target: HTMLElement, options: MapRenderOptions): MapInstance {
      const interactive = options.interactive ?? true
      let current: MapRenderOptions = options
      let selectedIndex: number | null = options.selectedIndex ?? null
      let selectedSplit: number | null = options.selectedSplitIndex ?? null
      let styleReady = false
      let styleErrorReported = false
      let currentRoute: MapActivityRoute | null = current.route ?? null
      let currentReplayRoute: MapReplayRoute | null = null
      let routeSource: GeoJSONSource | null = null
      let gradientSource: GeoJSONSource | null = null
      let travelledSource: GeoJSONSource | null = null
      let remainingSource: GeoJSONSource | null = null
      let lastFitKey = ''
      let selectedMarker: Marker | null = null
      let replayMarker: Marker | null = null
      let tooltipPopup: Popup | null = null
      let splitPopup: Popup | null = null
      let startFinishMarkers: Marker[] = []
      let splitMarkers: Marker[] = []
      let activityMarkers: Marker[] = []

      setWorkerUrl(workerUrl)
      const map = new MapLibreMap({
        container: target,
        style: styleUrl,
        center: [0, 0],
        zoom: 2,
        attributionControl: false,
        interactive,
        dragRotate: false,
        pitchWithRotate: false,
        touchPitch: false,
        maxPitch: 0,
        pixelRatio: Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2),
        reduceMotion:
          typeof window !== 'undefined' &&
          typeof window.matchMedia === 'function' &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      })
      map.addControl(new AttributionControl({ compact: true, customAttribution: attribution }))
      if (interactive) {
        map.addControl(
          new NavigationControl({ showCompass: false, visualizePitch: false }),
          'bottom-right',
        )
      }

      const selectedElement = markerElement('stride-map-selected-point')
      selectedMarker = new Marker({ element: selectedElement, anchor: 'center' })
      tooltipPopup = new Popup({
        closeButton: false,
        closeOnClick: false,
        offset: 16,
        maxWidth: '280px',
      })
      splitPopup = new Popup({
        closeButton: false,
        closeOnClick: false,
        offset: 14,
        maxWidth: '260px',
      })

      /** Tears down the current start, finish and split markers. */
      const clearMarkers = (): void => {
        for (const marker of [...startFinishMarkers, ...splitMarkers]) {
          marker.remove()
        }
        startFinishMarkers = []
        splitMarkers = []
      }

      /** Tears down the activity overview markers. */
      const clearActivityMarkers = (): void => {
        for (const marker of activityMarkers) {
          marker.remove()
        }
        activityMarkers = []
      }

      /** Draws clickable activity markers (DOM buttons for keyboard and screen-reader access). */
      const drawActivityMarkers = (): void => {
        clearActivityMarkers()
        for (const item of current.markers ?? []) {
          const element = document.createElement('button')
          element.type = 'button'
          element.className = `stride-map-activity-marker${item.selected ? ' stride-map-activity-marker--selected' : ''}`
          element.setAttribute('aria-label', item.label)
          element.setAttribute('title', item.label)
          element.setAttribute('aria-pressed', item.selected ? 'true' : 'false')
          element.addEventListener('click', (event) => {
            event.stopPropagation()
            current.onSelectMarker?.(item.id)
          })
          const marker = new Marker({ element, anchor: 'center' })
            .setLngLat([item.point.lng, item.point.lat])
            .addTo(map)
          activityMarkers.push(marker)
        }
      }

      /** Builds the tooltip content for a route sample, if the caller provides one. */
      const sampleTooltip = (index: number): HTMLElement | null => {
        const builder = current.renderTooltip
        if (!builder) {
          return null
        }
        const content = builder(index)
        if (!content) {
          return null
        }
        const wrapper = document.createElement('div')
        wrapper.className = 'stride-map-tooltip'
        wrapper.appendChild(content)
        return wrapper
      }

      /** Finds a split by its one-based number. */
      const splitByIndex = (index: number): MapSplit | undefined =>
        currentRoute?.splits.find((split) => split.index === index)

      /** Shows the selected split or sample marker and tooltip. */
      const renderSelection = (): void => {
        const split = selectedSplit === null ? undefined : splitByIndex(selectedSplit)
        if (split) {
          selectedMarker?.setLngLat([split.point.lng, split.point.lat]).addTo(map)
          tooltipPopup?.remove()
          const content = splitTooltip(split)
          if (content && splitPopup) {
            splitPopup
              .setLngLat([split.point.lng, split.point.lat])
              .setDOMContent(content)
              .addTo(map)
          } else {
            splitPopup?.remove()
          }
          return
        }
        splitPopup?.remove()
        const samples = currentRoute?.samples ?? []
        const sample = selectedIndex !== null ? samples[selectedIndex] : undefined
        if (!sample) {
          selectedMarker?.remove()
          tooltipPopup?.remove()
          return
        }
        selectedMarker?.setLngLat([sample.lng, sample.lat]).addTo(map)
        const content = sampleTooltip(selectedIndex!)
        if (content && tooltipPopup) {
          tooltipPopup.setLngLat([sample.lng, sample.lat]).setDOMContent(content).addTo(map)
        } else {
          tooltipPopup?.remove()
        }
      }

      /** Builds the popup content of a split marker. */
      const splitTooltip = (split: MapSplit): HTMLElement | null => {
        const builder = current.renderSplitTooltip
        if (!builder) {
          return null
        }
        const content = builder(split.index)
        if (!content) {
          return null
        }
        const wrapper = document.createElement('div')
        wrapper.className = 'stride-map-tooltip'
        const title = document.createElement('div')
        title.className = 'stride-map-tooltip__title'
        title.textContent = current.labels?.split?.(split.index) ?? String(split.index)
        wrapper.appendChild(title)
        wrapper.appendChild(content)
        return wrapper
      }

      /** Selects a sample from a map interaction and reports it once when it changed. */
      const selectFromMap = (index: number | null): void => {
        const clearedSplit = selectedSplit !== null
        selectedSplit = null
        if (clearedSplit) {
          current.onSelectSplit?.(null)
        }
        if (selectedIndex === index) {
          if (clearedSplit) {
            renderSelection()
          }
          return
        }
        selectedIndex = index
        renderSelection()
        current.onSelectIndex?.(index)
      }

      /** Selects a split from a map interaction and reports its identity. */
      const selectSplitFromMap = (splitIndex: number): void => {
        selectedSplit = splitIndex
        renderSelection()
        current.onSelectSplit?.(splitIndex)
      }

      /** Adds the route sources, layers and symbol image to the loaded style. */
      const addLayers = (): void => {
        if (!map.hasImage(CHEVRON_IMAGE_ID)) {
          map.addImage(CHEVRON_IMAGE_ID, createChevronImage())
        }
        map.addSource(ROUTE_SOURCE_IDS.route, {
          type: 'geojson',
          data: buildRouteLineFeatures(currentRoute, current.track),
        })
        map.addSource(ROUTE_SOURCE_IDS.gradient, {
          type: 'geojson',
          data: buildGradientLineFeatures(
            currentRoute && current.metric ? currentRoute.gradients[current.metric] : null,
          ),
        })
        map.addSource(REPLAY_SOURCE_IDS.travelled, {
          type: 'geojson',
          data: buildReplayLineFeatures(currentReplayRoute?.travelled ?? []),
        })
        map.addSource(REPLAY_SOURCE_IDS.remaining, {
          type: 'geojson',
          data: buildReplayLineFeatures(currentReplayRoute?.remaining ?? []),
        })
        routeSource = (map.getSource(ROUTE_SOURCE_IDS.route) as GeoJSONSource | undefined) ?? null
        gradientSource =
          (map.getSource(ROUTE_SOURCE_IDS.gradient) as GeoJSONSource | undefined) ?? null
        travelledSource =
          (map.getSource(REPLAY_SOURCE_IDS.travelled) as GeoJSONSource | undefined) ?? null
        remainingSource =
          (map.getSource(REPLAY_SOURCE_IDS.remaining) as GeoJSONSource | undefined) ?? null
        const colors = routeGradientColors(currentRoute, current.metric)
        for (const layer of buildRouteLayers({
          casing: ROUTE_CASING_COLOR,
          base: trackColor,
          gradient: colors,
        })) {
          map.addLayer(layer)
        }
        for (const layer of buildReplayLayers({
          travelled: trackColor,
          remaining: trackColor,
        })) {
          map.addLayer(layer)
        }
      }

      /** Returns the ordered bin colours of the active gradient. */
      const routeGradientColors = (
        route: MapActivityRoute | null,
        metric: MapRenderOptions['metric'],
      ): string[] => {
        const gradient = metric ? route?.gradients[metric] : undefined
        return gradient?.bins.map((bin) => bin.color) ?? []
      }

      /** Draws the current route data, markers and gradient onto the map. */
      const draw = (): void => {
        currentRoute = current.route ?? null
        if (!styleReady) {
          return
        }
        routeSource?.setData(buildRouteLineFeatures(currentRoute, current.track))
        const gradient = current.metric ? currentRoute?.gradients[current.metric] : undefined
        gradientSource?.setData(buildGradientLineFeatures(gradient))
        if (map.getLayer(ROUTE_LAYER_IDS.gradient)) {
          map.setPaintProperty(
            ROUTE_LAYER_IDS.gradient,
            'line-color',
            buildGradientColorExpression(
              gradient?.bins.map((bin) => bin.color) ?? [],
              trackColor,
            ) as never,
          )
        }
        updateReplaySources()
        applyReplayVisibility()
        drawMarkers()
        drawActivityMarkers()
        renderSelection()
      }

      /** Updates the replay route sources without touching layer visibility or styling. */
      const updateReplaySources = (): void => {
        travelledSource?.setData(buildReplayLineFeatures(currentReplayRoute?.travelled ?? []))
        remainingSource?.setData(buildReplayLineFeatures(currentReplayRoute?.remaining ?? []))
      }

      /** Shows the replay layers and hides the base/gradient layers while replay is active. */
      const applyReplayVisibility = (): void => {
        const replayActive = currentReplayRoute !== null
        for (const layerId of [
          ROUTE_LAYER_IDS.casing,
          ROUTE_LAYER_IDS.base,
          ROUTE_LAYER_IDS.chevrons,
        ]) {
          if (map.getLayer(layerId)) {
            map.setLayoutProperty(layerId, 'visibility', replayActive ? 'none' : 'visible')
          }
        }
        for (const layerId of [REPLAY_LAYER_IDS.remaining, REPLAY_LAYER_IDS.travelled]) {
          if (map.getLayer(layerId)) {
            map.setLayoutProperty(layerId, 'visibility', replayActive ? 'visible' : 'none')
          }
        }
        if (map.getLayer(ROUTE_LAYER_IDS.gradient)) {
          const gradient = current.metric ? currentRoute?.gradients[current.metric] : undefined
          map.setLayoutProperty(
            ROUTE_LAYER_IDS.gradient,
            'visibility',
            !replayActive && gradient && gradient.segments.length > 0 ? 'visible' : 'none',
          )
        }
      }

      /** Positions the reused replay playhead marker, adding it to the map only when created. */
      const positionReplayMarker = (point: GeoPoint): void => {
        if (replayMarker) {
          replayMarker.setLngLat([point.lng, point.lat])
          return
        }
        const element = markerElement(
          'stride-map-replay-marker',
          current.labels?.replay ?? 'Current position',
        )
        replayMarker = new Marker({ element, anchor: 'center' })
          .setLngLat([point.lng, point.lat])
          .addTo(map)
      }

      /** Draws start, finish and split markers from the current route. */
      const drawMarkers = (): void => {
        clearMarkers()
        const route = currentRoute
        const startPoint =
          current.track.start ??
          (route?.samples[0] ? { lat: route.samples[0].lat, lng: route.samples[0].lng } : undefined)
        const last = route?.samples[route.samples.length - 1]
        const finishPoint =
          current.track.finish ?? (last ? { lat: last.lat, lng: last.lng } : undefined)
        if (startPoint) {
          const marker = new Marker({
            element: markerElement(
              'stride-map-marker stride-map-marker--start',
              current.labels?.start ?? 'Start',
            ),
            anchor: 'center',
          })
            .setLngLat([startPoint.lng, startPoint.lat])
            .addTo(map)
          startFinishMarkers.push(marker)
        }
        if (finishPoint) {
          const marker = new Marker({
            element: markerElement(
              'stride-map-marker stride-map-marker--finish',
              current.labels?.finish ?? 'Finish',
            ),
            anchor: 'center',
          })
            .setLngLat([finishPoint.lng, finishPoint.lat])
            .addTo(map)
          startFinishMarkers.push(marker)
        }
        for (const split of route?.splits ?? []) {
          const element = document.createElement('button')
          element.type = 'button'
          element.className = 'stride-map-split-marker'
          element.textContent = String(split.index)
          const details = splitTooltip(split)
          const label =
            current.labels?.split?.(split.index) ?? details?.textContent ?? String(split.index)
          element.setAttribute('aria-label', label)
          element.title = label
          element.addEventListener('mouseenter', () => {
            if (details && splitPopup) {
              splitPopup
                .setLngLat([split.point.lng, split.point.lat])
                .setDOMContent(details)
                .addTo(map)
            }
          })
          element.addEventListener('mouseleave', () => {
            if (selectedSplit !== null) {
              renderSelection()
            } else {
              splitPopup?.remove()
            }
          })
          element.addEventListener('click', (event) => {
            event.stopPropagation()
            selectSplitFromMap(split.index)
          })
          const marker = new Marker({ element, anchor: 'center' })
            .setLngLat([split.point.lng, split.point.lat])
            .addTo(map)
          splitMarkers.push(marker)
        }
      }

      /** Fits the viewport to the current route or markers, without animating. */
      const fit = (): void => {
        const bounds =
          boundsOfRoute(currentRoute, current.track) ?? boundsOfMarkers(current.markers ?? [])
        if (!bounds) {
          map.jumpTo({ center: [0, 0], zoom: 2 })
          return
        }
        const [[south, west], [north, east]] = bounds
        if (south === north && west === east) {
          map.jumpTo({ center: [west, south], zoom: 16 })
          return
        }
        map.fitBounds(toMapLibreBounds(bounds), { padding: 40, maxZoom: 17, duration: 0 })
      }

      /** Identifies the geometry so updates only refit when the route or markers changed. */
      const fitKey = (): string => {
        const markers = (current.markers ?? [])
          .map((marker) => `${marker.id}:${marker.point.lat}:${marker.point.lng}`)
          .join(',')
        const samples = currentRoute?.samples
        if (samples && samples.length > 0) {
          const first = samples[0]!
          const last = samples[samples.length - 1]!
          return `${samples.length}:${first.lat}:${first.lng}:${last.lat}:${last.lng}:${markers}`
        }
        const points = current.track.points
        if (points.length === 0) {
          return markers ? `markers:${markers}` : 'empty'
        }
        const first = points[0]!
        const last = points[points.length - 1]!
        return `${points.length}:${first.lat}:${first.lng}:${last.lat}:${last.lng}:${markers}`
      }

      /** Handles a pointer interaction over the route. */
      const handlePointer = (
        event: {
          point: { x: number; y: number }
          lngLat: { lng: number; lat: number }
          originalEvent?: { target: EventTarget | null }
        },
        click = false,
      ): void => {
        if (!interactive || !styleReady || !currentRoute || currentRoute.samples.length === 0) {
          return
        }
        const target = event.originalEvent?.target
        if (
          target instanceof Element &&
          target.closest('.maplibregl-marker') &&
          !target.closest('.stride-map-selected-point, .stride-map-replay-marker')
        ) {
          return
        }
        if (!isPointOnRoute(map, event.point)) {
          return
        }
        const nearest = nearestSampleIndex(currentRoute.samples, event.lngLat.lng, event.lngLat.lat)
        if (nearest === null) {
          return
        }
        selectFromMap(nearest)
        if (click) {
          current.onActivateIndex?.(nearest)
        }
      }

      map.on('load', () => {
        styleReady = true
        current.onStyleLoad?.()
        addLayers()
        draw()
        lastFitKey = fitKey()
        fit()
      })
      map.on('click', (event) => handlePointer(event, true))
      map.on('mousemove', (event) => {
        if (selectedSplit !== null) {
          return
        }
        handlePointer(event)
      })
      map.on('error', (event) => {
        if (isSourceErrorEvent(event)) {
          return
        }
        if (!styleReady && !styleErrorReported) {
          styleErrorReported = true
          current.onStyleLoadError?.()
        }
      })
      map.on('webglcontextlost', () => {
        current.onContextLost?.()
      })

      const resizeObserver =
        typeof ResizeObserver !== 'undefined'
          ? new ResizeObserver(() => {
              map.resize()
            })
          : null
      resizeObserver?.observe(target)

      return {
        update(next: MapRenderOptions): void {
          const previousSelection = selectedIndex
          current = next
          currentRoute = next.route ?? null
          if (next.selectedIndex !== undefined) {
            selectedIndex = next.selectedIndex
          } else if (previousSelection !== null) {
            selectedIndex = previousSelection
          }
          if (next.selectedSplitIndex !== undefined) {
            selectedSplit = next.selectedSplitIndex
          }
          draw()
          if (styleReady) {
            const nextKey = fitKey()
            if (nextKey !== lastFitKey) {
              lastFitKey = nextKey
              fit()
            }
          }
        },
        recenter(): void {
          fit()
        },
        setSelection(index: number | null): void {
          selectedIndex = index
          if (styleReady) {
            renderSelection()
          }
        },
        setSplitSelection(splitIndex: number | null): void {
          selectedSplit = splitIndex
          if (styleReady) {
            renderSelection()
          }
        },
        setReplayRoute(route: MapReplayRoute | null): void {
          const wasActive = currentReplayRoute !== null
          const active = route !== null
          currentReplayRoute = route
          if (!styleReady || (!wasActive && !active)) {
            return
          }
          updateReplaySources()
          if (wasActive !== active) {
            applyReplayVisibility()
          }
        },
        setReplayPosition(point: GeoPoint | null, options?: MapReplayPositionOptions): void {
          if (!point) {
            replayMarker?.remove()
            replayMarker = null
            return
          }
          positionReplayMarker(point)
          if (options?.follow) {
            const center: [number, number] = [point.lng, point.lat]
            if (options.animate) {
              map.easeTo({ center, duration: 300, essential: true })
            } else {
              map.jumpTo({ center })
            }
          }
        },
        resize(): void {
          map.resize()
        },
        destroy(): void {
          resizeObserver?.disconnect()
          clearMarkers()
          clearActivityMarkers()
          selectedMarker?.remove()
          replayMarker?.remove()
          tooltipPopup?.remove()
          splitPopup?.remove()
          map.remove()
        },
      }
    },
    mountHeatmap(target: HTMLElement, options: HeatmapRenderOptions): HeatmapInstance {
      return leaflet.mountHeatmap(target, options)
    },
  }
}
