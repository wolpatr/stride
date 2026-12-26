import type { MapConfig } from '@/features/config/types'

/** Default OpenStreetMap raster tiles and OpenFreeMap vector style used when server settings are unavailable. */
export const DEFAULT_MAP_CONFIG: Readonly<MapConfig> = Object.freeze({
  tileUrl: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  attribution:
    '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  styleUrl: 'https://tiles.openfreemap.org/styles/liberty',
  styleAttribution:
    '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a> contributors ' +
    '&copy; <a href="https://openmaptiles.org/" target="_blank">OpenMapTiles</a> ' +
    '&copy; <a href="https://openfreemap.org/" target="_blank">OpenFreeMap</a>',
})
