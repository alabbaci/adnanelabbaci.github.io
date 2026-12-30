/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* Cinematic basemap styles on OpenFreeMap vector tiles (OpenMapTiles schema).
   Free, no API key, no usage cap. No basemap labels on purpose — the data layers
   and our own (Arabic-capable) HTML labels carry the story.
   Two styles that follow the site theme: light "survey paper" and dark "dusk". */

const OFM = "https://tiles.openfreemap.org/planet";

const PALETTES = {
  light: {
    bg: "#e9edf6",
    bgGlobe: "#dfe6f6",
    waterGlobe: "#9fb4e3",
    land: "#eef1f8",
    green: "#dfeae4",
    water: "#c3d2f0",
    waterLine: "#a9bde6",
    roadMinor: "#ffffff",
    roadMajor: "#f7f8fc",
    roadMotor: "#c9d3f2",
    rail: "#d5dbea",
    building: "#dde2ef",
    buildingTop: "#cfd6e8",
    sky: "#cdd9f5",
    horizon: "#f3f6fd",
    fog: "#e9edf6",
  },
  /* "dusk": lifted slate-indigo land, deeper blue water, roads like evening light */
  dark: {
    bg: "#1b2032",
    bgGlobe: "#2c3557",
    waterGlobe: "#141a2c",
    land: "#1d2235",
    green: "#1d2a35",
    water: "#151c30",
    waterLine: "#2a3658",
    roadMinor: "#252b42",
    roadMajor: "#30385a",
    roadMotor: "#4a5794",
    rail: "#2a3048",
    building: "#262d44",
    buildingTop: "#323a57",
    sky: "#232a45",
    horizon: "#3b4775",
    fog: "#1b2032",
  },
};

const line = (id, filter, color, widths, extra = {}) => ({
  id, type: "line", source: "ofm", "source-layer": "transportation", filter,
  layout: { "line-cap": "round", "line-join": "round" },
  paint: {
    "line-color": color,
    "line-width": ["interpolate", ["exponential", 1.6], ["zoom"], ...widths],
    ...extra,
  },
});

export function basemapStyle(theme = "light") {
  const p = PALETTES[theme] || PALETTES.light;
  const notTunnel = ["!=", ["get", "brunnel"], "tunnel"];
  return {
    version: 8,
    projection: { type: "globe" },
    sky: {
      "sky-color": p.sky,
      "horizon-color": p.horizon,
      "fog-color": p.fog,
      "sky-horizon-blend": 0.7,
      "horizon-fog-blend": 0.6,
      "fog-ground-blend": 0.85,
      "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 1, 7, 0.7, 11, 0.15],
    },
    light: { anchor: "viewport", color: "#ffffff", intensity: theme === "dark" ? 0.3 : 0.22, position: [1.3, 205, 38] },
    sources: {
      ofm: {
        type: "vector",
        url: OFM,
        attribution: '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a> © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
      },
    },
    layers: [
      { id: "bg", type: "background", paint: { "background-color": ["interpolate", ["linear"], ["zoom"], 2, p.bgGlobe, 7, p.bg] } },
      { id: "land", type: "fill", source: "ofm", "source-layer": "landuse", paint: { "fill-color": p.land, "fill-opacity": 0.6 } },
      { id: "green", type: "fill", source: "ofm", "source-layer": "landcover", filter: ["match", ["get", "class"], ["grass", "wood", "farmland", "wetland"], true, false], paint: { "fill-color": p.green, "fill-opacity": 0.75 } },
      { id: "park", type: "fill", source: "ofm", "source-layer": "park", paint: { "fill-color": p.green, "fill-opacity": 0.8 } },
      { id: "water", type: "fill", source: "ofm", "source-layer": "water", filter: notTunnel, paint: { "fill-color": ["interpolate", ["linear"], ["zoom"], 2, p.waterGlobe, 7, p.water] } },
      { id: "water-edge", type: "line", source: "ofm", "source-layer": "water", minzoom: 9, filter: notTunnel, paint: { "line-color": p.waterLine, "line-width": 0.7, "line-opacity": 0.55 } },
      { id: "waterway", type: "line", source: "ofm", "source-layer": "waterway", minzoom: 8, paint: { "line-color": p.water, "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.5, 14, 3] } },
      line("road-minor", ["all", notTunnel, ["match", ["get", "class"], ["minor", "service", "track"], true, false]], p.roadMinor, [11, 0.2, 16, 4], { "line-opacity": 0.9 }),
      line("road-major", ["all", notTunnel, ["match", ["get", "class"], ["primary", "secondary", "tertiary", "trunk"], true, false]], p.roadMajor, [8, 0.3, 16, 7]),
      line("rail", ["all", notTunnel, ["==", ["get", "class"], "rail"]], p.rail, [9, 0.3, 16, 2], { "line-dasharray": [2, 2] }),
      line("road-motorway", ["all", notTunnel, ["==", ["get", "class"], "motorway"]], p.roadMotor, [5, 0.4, 10, 1.4, 16, 9], { "line-opacity": 1 }),
      {
        id: "buildings-3d", type: "fill-extrusion", source: "ofm", "source-layer": "building", minzoom: 12.5,
        paint: {
          "fill-extrusion-color": ["interpolate", ["linear"], ["coalesce", ["get", "render_height"], 6], 0, p.building, 40, p.buildingTop],
          "fill-extrusion-height": ["coalesce", ["get", "render_height"], 6],
          "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
          "fill-extrusion-opacity": ["interpolate", ["linear"], ["zoom"], 12.5, 0, 13.5, 0.85],
        },
      },
    ],
  };
}
