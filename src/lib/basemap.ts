// Keyless free basemaps for the whole app (no API token). Four raster styles
// (satellite imagery gets place/trail labels composited from CARTO; the street
// and topo styles carry their own), plus shared 3D terrain from the AWS
// Terrarium DEM. All tiles are CORS-enabled so the WebGL canvas stays readable
// for the MP4 export. Defined here once so the three map pages share one config.
import type { Map, RasterSourceSpecification, StyleSpecification } from "maplibre-gl"

export type BasemapKey = "clarity" | "topo" | "carto" | "osm"

export interface Basemap {
  key: BasemapKey
  name: string
  desc: string
  style: StyleSpecification
}

// maplibre `tiles` takes explicit URLs (no Leaflet `{s}`), so spell out CARTO's subdomains.
const CARTO_SUBDOMAINS = ["a", "b", "c", "d"]

function raster(tiles: string[], maxzoom: number, attribution: string): RasterSourceSpecification {
  return { type: "raster", tileSize: 256, maxzoom, tiles, attribution }
}

/** Single-source raster style (street/topo tiles carry their own labels). */
function rasterStyle(source: RasterSourceSpecification): StyleSpecification {
  return { version: 8, sources: { base: source }, layers: [{ id: "base", type: "raster", source: "base" }] }
}

export const DEFAULT_BASEMAP: BasemapKey = "clarity"

export const BASEMAPS: Basemap[] = [
  {
    key: "clarity",
    name: "Satellite",
    desc: "Esri Clarity imagery",
    // Imagery has no labels of its own — composite CARTO's label-only tiles on
    // top (the maplibre equivalent of the old satellite-streets-v12).
    style: {
      version: 8,
      sources: {
        satellite: raster(
          ["https://clarity.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
          19,
          "Imagery © Esri, Maxar, Earthstar Geographics",
        ),
        labels: raster(
          CARTO_SUBDOMAINS.map((s) => `https://${s}.basemaps.cartocdn.com/rastertiles/voyager_only_labels/{z}/{x}/{y}.png`),
          20,
          "© OpenStreetMap contributors © CARTO",
        ),
      },
      layers: [
        { id: "satellite", type: "raster", source: "satellite" },
        { id: "labels", type: "raster", source: "labels" },
      ],
    },
  },
  {
    key: "topo",
    name: "Topographic",
    desc: "Contours and trails",
    style: rasterStyle(
      raster(
        ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}"],
        19,
        "© Esri, HERE, Garmin, FAO, NOAA, USGS",
      ),
    ),
  },
  {
    key: "carto",
    name: "Streets",
    desc: "CARTO Voyager",
    style: rasterStyle(
      raster(
        CARTO_SUBDOMAINS.map((s) => `https://${s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png`),
        20,
        "© OpenStreetMap contributors © CARTO",
      ),
    ),
  },
  {
    key: "osm",
    name: "OpenStreetMap",
    desc: "Classic street map",
    style: rasterStyle(raster(["https://tile.openstreetmap.org/{z}/{x}/{y}.png"], 19, "© OpenStreetMap contributors")),
  },
]

export function isBasemapKey(key: unknown): key is BasemapKey {
  return BASEMAPS.some((b) => b.key === key)
}

/** Style for a basemap key — passed straight to `new maplibregl.Map({ style })`
 * or `map.setStyle(...)`. Unknown keys fall back to the default satellite. */
export function basemapStyle(key: BasemapKey): StyleSpecification {
  return (BASEMAPS.find((b) => b.key === key) ?? BASEMAPS[0]).style
}

/** Adds the 3D terrain (Terrarium DEM) + atmospheric sky. Call inside `map.on("load")`
 * (and again after a `setStyle` swap — a new style starts without them).
 * Terrarium tiles top out at z13 — maplibre overzooms above that. */
export function addTerrainAndSky(map: Map): void {
  map.addSource("dem", {
    type: "raster-dem",
    encoding: "terrarium",
    tileSize: 256,
    maxzoom: 13,
    tiles: ["https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"],
  })
  map.setTerrain({ source: "dem", exaggeration: 1.2 })
  // Recreates the old #dce8df cream horizon haze (setFog has no maplibre equivalent).
  map.setSky({
    "sky-color": "#a9c7dd",
    "horizon-color": "#dce8df",
    "fog-color": "#dce8df",
    "sky-horizon-blend": 0.6,
    "horizon-fog-blend": 0.6,
    "fog-ground-blend": 0.4,
    "atmosphere-blend": 0.7,
  })
}
