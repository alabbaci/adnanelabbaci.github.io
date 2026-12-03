# Project index

One page that links every project on the site, grouped by place.

**▶ [`index.html`](index.html)**, served by GitHub Pages at `/projects/`.

It is plain HTML and CSS with a few lines of JavaScript for the place filter.
Nothing is fetched at runtime: the font is `../vendor/fonts/inter/` (Inter,
SIL Open Font License) and the pictures are in `img/`.

## Adding a project

1. Add a `<li class="row" data-place="…">` to the list in `index.html`, with
   the next index number. `data-place` is one of `dakhla`, `rabat`, `atlas`,
   `morocco`, `beyond` and decides which filter shows the row.
2. Add the link to the matching footer column.
3. Update the page counts: the hero text, the `Index` line under it and the
   `12 pages` label next to the section title.
4. Optional: add a card under "Views" with a 1200 × 750 JPEG in `img/`.

## Design

The look follows the Palantir entry of
[VoltAgent/awesome-design-md](https://github.com/VoltAgent/awesome-design-md)
(`design-md/palantir/DESIGN.md`, analysed by getdesign.md): near-black ink
`#1e2124`, a grey ladder, one forest-green marker colour used only for the
dots and the mark, 1px hairline rules, 2–4px radii, decimal section indices
and a 50/50 light and dark closing band. Inter stands in for the proprietary
Alliance typeface, as that document suggests. The page is not affiliated with
Palantir and uses none of its logos or text.

`img/hero.jpg` is the root Dakhla heat map with its panel hidden.
`img/energy.jpg` and `img/morocco4x.jpg` are screenshots of those pages; the
other pictures are resized from `../images/` and `../rabat-roam/docs/`.
