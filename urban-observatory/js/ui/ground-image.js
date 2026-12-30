/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* The baked basemap under the 3D city: its description and its image, downloaded and decoded
   once per page and shared by the 3D ground, the overview inset and the home page's backdrop. */
const cache = new Map();
export function basemapImage(jsonUrl) {
  if (!cache.has(jsonUrl)) {
    const p = fetch(jsonUrl)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`basemap ${r.status}`))))
      .then(async (meta) => {
        const url = new URL(meta.image || "basemap.jpg", new URL(jsonUrl, location.href)).href;
        const img = new Image();
        img.decoding = "async";
        img.fetchPriority = "low";
        img.src = url;
        await img.decode();
        return { meta, img, url };
      });
    p.catch(() => cache.delete(jsonUrl));
    cache.set(jsonUrl, p);
  }
  return cache.get(jsonUrl);
}
