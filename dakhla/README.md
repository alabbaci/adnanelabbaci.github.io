# One week in Dakhla

An animated 3D view of Dakhla, on its peninsula between the Atlantic and
the bay, that plays a period hour by hour: 3,639 buildings with their
shadows, outdoor comfort at 8 places, model weather at 9 points, the
Atlantic swell, the air, and the sun from its true position.

**▶ Dashboard: [`index.html`](index.html)**, served by GitHub Pages at
`/dakhla/`.

![One week in Dakhla](../images/dakhla_dashboard.jpg)

One of three city pages on a shared engine: the engine, the pipeline, the
comfort index and the limits are described in
[`../cityweek/README.md`](../cityweek/README.md). This page is configured in
[`../cityweek/cities/dakhla.json`](../cityweek/cities/dakhla.json). It
complements the two other Dakhla pages of this repository, the
[3D heat map](../README.md) and the [digital twin](../citytwin/README.md).

## The scene

A window of 13.3 km by 16.6 km along the peninsula: the town on the bay
side, the airport, the port island to the south and Foum Labouir beach to
the north, with the Atlantic to the west and the bay to the east.

Places scored for outdoor comfort: city centre, old port, western
districts, southern districts, airport, northern bay shore, Atlantic shore
and Foum Labouir beach. Weather only: the port island. Overture has few
named places here, so most are named for where they are.

## Particular to Dakhla

- **Few footprints.** Overture has 3,639 footprints for a town of some
  160,000 people: many are whole blocks drawn as one building, and some
  districts are missing. The scene shows the town's shape, not each house.
- **Heights are close to a guess.** OpenStreetMap gives a floor count for
  837 buildings, 782 of them "2 floors", and a height for 2. The other
  2,764 take the value of their 90 m cell in GHSL (GHS-BUILT-H 2018).
  Against the OpenStreetMap values GHSL is off by 2.3 m on average, where
  one flat guess would be off by 0.4 m: here GHSL does no better than a
  guess. Median height 6.4 m, the tallest 22 m. Buildings are drawn three
  times their height so that the low town reads at all.
- **The bay is drawn calm.** The wave model describes the open Atlantic,
  not the bay behind the peninsula, so swell and surf are drawn on the
  ocean side only.
- **The nearest model cell is asked for.** Open-Meteo normally picks a land
  cell, which for places on this narrow peninsula is on the mainland
  across the bay: on the afternoon this was checked it read 28 °C beside
  20 °C two kilometres away. The page asks for the nearest cell instead;
  the 9 places then fall in 4 cells that agree within about 1 °C.
- **Wind.** Dakhla is windy most of the year: the wind streaks rarely rest,
  and wind is what most often lowers the comfort index here.
- No tramway or railway exists, so the legend does not list them. Times
  are local time: GMT since 20 September 2026.
