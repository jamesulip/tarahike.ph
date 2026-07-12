// Keyless free basemap for the whole app (no API token). Satellite imagery from
// Esri World Imagery, place/trail labels from CARTO, 3D terrain from the AWS
// Terrarium DEM. All three are CORS-enabled so the WebGL canvas stays readable
// for the MP4 export. Ported here once so the three map pages share one config.
import type { Map, StyleSpecification } from "maplibre-gl"

/** Composited satellite + labels raster style — the maplibre equivalent of the
 * old `mapbox://styles/mapbox/satellite-streets-v12`. Passed straight to
 * `new maplibregl.Map({ style: SATELLITE_STYLE })`. */
export const SATELLITE_STYLE: StyleSpecification = {
  version: 8,
  sources: {
    satellite: {
      type: "raster",
      tileSize: 256,
      maxzoom: 19,
      tiles: ["https://services.arcgisonline.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
      attribution: "Imagery © Esri, Maxar, Earthstar Geographics",
    },
    labels: {
      type: "raster",
      tileSize: 256,
      maxzoom: 20,
      // maplibre `tiles` takes explicit URLs (no Leaflet `{s}`), so spell out CARTO's subdomains.
      tiles: ["a", "b", "c", "d"].map((s) => `https://${s}.basemaps.cartocdn.com/rastertiles/voyager_only_labels/{z}/{x}/{y}.png`),
      attribution: "© OpenStreetMap contributors © CARTO",
    },
  },
  layers: [
    { id: "satellite", type: "raster", source: "satellite" },
    { id: "labels", type: "raster", source: "labels" },
  ],
}

/** Adds the 3D terrain (Terrarium DEM) + atmospheric sky. Call inside `map.on("load")`.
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
