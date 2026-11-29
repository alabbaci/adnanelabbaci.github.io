# One week in Rabat

An animated 3D view of Rabat and Salé that plays a period hour by hour:
93,945 buildings with their shadows, outdoor comfort at 12 places, model
weather at 15 points, the Atlantic swell, the air, and the sun from its
true position.

**▶ Dashboard: [`index.html`](index.html)**, served by GitHub Pages at
`/rabat/`.

![One week in Rabat](../images/rabat_dashboard.jpg)

One of three city pages on a shared engine: the engine, the pipeline, the
comfort index and the limits are described in
[`../cityweek/README.md`](../cityweek/README.md). This page is configured in
[`../cityweek/cities/rabat.json`](../cityweek/cities/rabat.json).

## The scene

A window of 16.6 km by 16.6 km: Rabat from the Kasbah of the Udayas to Hay
Riad, Salé across the Bou Regreg, the airport to the east and the Atlantic
to the north-west. Tramway (50 km of track drawn) and railway included.

Places scored for outdoor comfort: Kasbah of the Udayas, Bab el Had, Hassan
Tower, Rabat Ville Station, Chellah, Agdal, the Océan seafront, Souissi,
Hay Riad, Bouregreg Marina, Salé Medina and Tabriquet. Weather only:
Moulay Abdellah Stadium, Hay Karima and the airport.

## Building heights

Google's Open Buildings 2.5D raster, used for Alexandria, stops at
Morocco's borders. Here heights come from OpenStreetMap where it has them
and from the GHSL grid elsewhere:

| Height comes from | Buildings |
|---|---|
| OpenStreetMap `height` | 5,063 |
| OpenStreetMap floor count × 3.2 m | 3,248 |
| GHSL GHS-BUILT-H 2018, the 90 m cell the footprint stands in | 83,933 |
| One storey (4 m) by default: GHSL does not see the footprint as built | 1,701 |

Against the 8,308 buildings where OpenStreetMap gives a value, GHSL is off
by 3.2 m on average (median 2.3 m) with a bias of −1.2 m. Guessing one
height for every building would be off by 3.6 m, so **GHSL adds little**:
it gives one average per 90 m cell, neighbours stand equally tall, and
towers vanish into the average. What stands out in the scene is what
OpenStreetMap describes, such as the 250 m Mohammed VI Tower in Salé.
Median height 7.7 m, one building in ten above 11.7 m, 61 buildings of 30 m
or more.

## Particular to Rabat

- The ground is drawn flat, although Rabat climbs from the ocean to a
  plateau some 100 m up and the Bou Regreg cuts a valley between it and
  Salé. Shadows and views across the valley are therefore approximate.
- Places are read at the height of the model's own terrain, not at one
  fixed height, since Hay Riad stands well above the Kasbah.
- Times are Morocco time: GMT since 20 September 2026.
- The 15 places fall in 4 weather model cells.
