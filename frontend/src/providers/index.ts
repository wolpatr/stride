/**
 * Render-provider registration. Wires the concrete Leaflet and Chart.js
 * implementations into their seams during bootstrap. The heavy mapping and
 * charting libraries are dynamically imported so they load as separate chunks —
 * pages that never render a map or chart (login, lists) don't pay for them.
 * The MapLibre activity-map provider is loaded lazily only when an activity map mounts.
 */
import { readonly, ref, type Ref } from 'vue'

import type { MapProvider } from '@/composables/useMapProvider'

import { setChartProvider } from '@/composables/useChartProvider'
import { setMapProvider, useMapProvider } from '@/composables/useMapProvider'

import type { LeafletMapProviderConfig } from './leafletMapProvider'
import { supportsWebGl2 } from './maplibreRoute'

/** Public map configuration used by both the Leaflet fallback/heatmap and the lazy MapLibre provider. */
export interface RenderProviderConfig extends LeafletMapProviderConfig {
  /** External vector style URL for the MapLibre activity map. */
  styleUrl?: string
  /** Attribution HTML required by the vector style provider. */
  styleAttribution?: string
}

const renderProvidersReady = ref(false)
let mapConfig: RenderProviderConfig = {}
let maplibreProviderPromise: Promise<MapProvider> | null = null

/**
 * Reactive readiness of the render providers. The provider seams are not
 * reactive, so a deep-linked map/chart view can mount before
 * {@link registerRenderProviders} resolves; consumers watch this flag and mount
 * their renderer once it flips `true`.
 *
 * @returns A readonly ref that becomes `true` once both providers are installed.
 */
export function useRenderProvidersReady(): Ref<boolean> {
  return readonly(renderProvidersReady) as Ref<boolean>
}

/**
 * Loads and registers the default map and chart providers. Safe to call once
 * during bootstrap; resolves after both providers are installed.
 *
 * @param config - Public raster tile and vector style configuration.
 * @returns A promise that resolves once both providers are installed.
 */
export async function registerRenderProviders(config: RenderProviderConfig = {}): Promise<void> {
  mapConfig = config
  const [{ createLeafletMapProvider }, { createChartJsChartProvider }] = await Promise.all([
    import('./leafletMapProvider'),
    import('./chartJsChartProvider'),
  ])
  setMapProvider(createLeafletMapProvider(config))
  setChartProvider(createChartJsChartProvider())
  renderProvidersReady.value = true
}

/**
 * Resolves the provider for the activity detail map. Uses MapLibre when WebGL2
 * is available, loading its chunk lazily; otherwise falls back to the
 * registered Leaflet provider (heatmap/basic fallback). A failed chunk load
 * also falls back rather than leaving the map blank.
 *
 * @returns The provider to mount plus whether it is the no-WebGL/failure fallback.
 */
export async function loadActivityMapProvider(): Promise<{
  provider: MapProvider
  fallback: boolean
}> {
  if (supportsWebGl2()) {
    try {
      maplibreProviderPromise ??= import('./maplibreMapProvider').then(
        ({ createMapLibreMapProvider }) =>
          createMapLibreMapProvider({
            styleUrl: mapConfig.styleUrl,
            attribution: mapConfig.styleAttribution,
            tileUrl: mapConfig.tileUrl,
            tileAttribution: mapConfig.attribution,
            maxZoom: mapConfig.maxZoom,
          }),
      )
      const provider = await maplibreProviderPromise
      return { provider, fallback: false }
    } catch {
      maplibreProviderPromise = null
    }
  }
  return { provider: useMapProvider().provider, fallback: true }
}
