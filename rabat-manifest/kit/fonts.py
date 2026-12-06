"""Font lookup for the HUDs, the sheets and the generated textures.

The three films were set in Bahnschrift, Consolas, Segoe UI and Ink Free, which ship with Windows.
On other systems the closest installed font is used: the letters change, the layout holds.
Set MANIFEST_FONTS to a folder to search it first.

from fonts import font;  f = font("ui", 21, weight="SemiBold")
"""
import os
from pathlib import Path

from PIL import ImageFont

DIRS = [Path(p) for p in (
    os.environ.get("MANIFEST_FONTS", ""), "C:/Windows/Fonts", str(Path.home() / ".fonts"), str(Path.home() / "Library/Fonts"),
    "/Library/Fonts", "/System/Library/Fonts", "/System/Library/Fonts/Supplemental", "/usr/share/fonts", "/usr/local/share/fonts") if p]

KINDS = {
    "ui": ["bahnschrift.ttf", "InterDisplay-SemiBold.otf", "DIN Alternate Bold.ttf", "DejaVuSansCondensed-Bold.ttf", "LiberationSansNarrow-Bold.ttf", "DejaVuSans-Bold.ttf",
           "Arial Bold.ttf", "arialbd.ttf", "Helvetica.ttc"],
    "sans": ["segoeui.ttf", "Inter-Regular.otf", "DejaVuSans.ttf", "LiberationSans-Regular.ttf", "Arial.ttf", "arial.ttf", "Helvetica.ttc"],
    "sans_bold": ["seguisb.ttf", "Inter-SemiBold.otf", "DejaVuSans-Bold.ttf", "LiberationSans-Bold.ttf", "Arial Bold.ttf", "arialbd.ttf", "Helvetica.ttc"],
    "mono": ["consola.ttf", "DejaVuSansMono.ttf", "LiberationMono-Regular.ttf", "Menlo.ttc", "cour.ttf"],
    "mono_bold": ["consolab.ttf", "DejaVuSansMono-Bold.ttf", "LiberationMono-Bold.ttf", "Menlo.ttc", "courbd.ttf"],
    "hand": ["Inkfree.ttf", "Bradley Hand Bold.ttf", "Chalkboard.ttc", "comic.ttf", "Comic Sans MS.ttf", "DejaVuSans-Oblique.ttf"],
}
_found = {}
_index = None


def _all_fonts():
    global _index
    if _index is None:
        _index = {}
        for d in DIRS:
            if not d.is_dir():
                continue
            for ext in ("*.ttf", "*.ttc", "*.otf"):
                for f in d.rglob(ext):
                    _index.setdefault(f.name.lower(), f)
    return _index


def find(kind):
    """Path of the first installed candidate for this kind, or None."""
    if kind not in _found:
        idx = _all_fonts()
        _found[kind] = next((idx[n.lower()] for n in KINDS[kind] if n.lower() in idx), None)
    return _found[kind]


def font(kind, size, weight=None):
    """A PIL font. weight is a variation name ("SemiBold", "Bold", "Regular") and is applied when the font has it."""
    p = find(kind)
    if p is None:
        return ImageFont.load_default(size)
    f = ImageFont.truetype(str(p), size)
    if weight:
        try:
            f.set_variation_by_name(weight)
        except Exception:
            pass
    return f


if __name__ == "__main__":
    for k in KINDS:
        print(f"{k:10s} {find(k)}")
