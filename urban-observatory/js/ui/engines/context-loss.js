/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

/* A lost WebGL context (a phone reclaiming GPU memory, a tab left in the background) blanks the
   canvas for good. The scene's render targets — the environment map, the shadow map, the
   composer's buffers — come back empty after a restore, so the canvas is not revived in place:
   a quiet card over it says the view paused and offers a reload, which rebuilds it whole.
   Returns the cleanup for the engine's destroy(). */

import { t } from "../../core/i18n.js";

export function watchContextLoss(canvas, container) {
  let card = null;
  const onLost = () => {
    if (card) return;
    card = document.createElement("div");
    card.className = "gl-lost";
    card.setAttribute("role", "status");
    const msg = document.createElement("p");
    msg.textContent = t("gl_lost");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn";
    btn.textContent = t("gl_lost_reload");
    btn.addEventListener("click", () => location.reload());
    card.append(msg, btn);
    container.appendChild(card);
  };
  canvas.addEventListener("webglcontextlost", onLost);
  return () => {
    canvas.removeEventListener("webglcontextlost", onLost);
    card?.remove();
  };
}
