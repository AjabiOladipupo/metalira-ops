"""Makes the two fonts the screens use (src/app/fonts): Inter and Space Grotesk, one woff2 each.

Google's "latin" files, which the app used before, have no ọ, no ₦ and no tone marks, so a browser drew
those from another font and put the marks beside the letters. These are made from the same upstream files,
so every plain letter has the same shape, width and line height as before, with:
- the ready-made letters of compose_accents.py, chosen by "ccmp", which no browser setting turns off
  (letter-spacing turns off "liga" and "calt", never "ccmp");
- ₦, the Hausa letters and Latin Extended-A;
- only the weights the app uses, as one variable file: 400 to 700 and 500 to 700.

Both fonts are SIL OFL 1.1 with no reserved name; the licences are beside the files.
Upstream files: Inter[opsz,wght].ttf and SpaceGrotesk[wght].ttf from github.com/google/fonts (ofl/).
  pip install fonttools==4.69.1 brotli==1.2.1
  python scripts/fonts/web_fonts.py <folder with the upstream files> src/app/fonts
"""

import sys
import tempfile
from pathlib import Path

from fontTools.designspaceLib import AxisDescriptor, DesignSpaceDocument, SourceDescriptor
from fontTools.subset import Options, Subsetter
from fontTools.ttLib import TTFont
from fontTools.varLib import build
from fontTools.varLib.instancer import instantiateVariableFont

from compose_accents import ABOVE, BELOW, HOOKED, compose

# Vowels, m, n and s: the letters Nigerian languages mark. Any other pair is placed by the font's own anchors.
LETTERS = "AEIOUMNSaeioumns" + HOOKED
# Google's "latin" range, then what it lacks.
CHARACTERS = {
    *range(0x20, 0x7F), *range(0xA0, 0x180), 0x237, 0x2BB, 0x2BC, 0x2C6, 0x2DA, 0x2DC,
    *range(0x2000, 0x2070), 0x20A6, 0x20AC, 0x2122, 0x2191, 0x2193, 0x2212, 0x2215, 0xFEFF, 0xFFFD,
    *(ord(c) for c in HOOKED), *(ord(m) for m in BELOW + ABOVE if m),
}  # fmt: skip
FEATURES = ["calt", "ccmp", "dnom", "frac", "kern", "liga", "locl", "mark", "mkmk", "numr", "pnum", "tnum"]
FONTS = [
    ("Inter[opsz,wght].ttf", "Inter.woff2", {"opsz": 14}, (400, 700)),
    ("SpaceGrotesk[wght].ttf", "SpaceGrotesk.woff2", {}, (500, 700)),
]


def subset(font: TTFont, characters: set[int]) -> None:
    options = Options()
    options.layout_features = FEATURES
    options.notdef_outline = True
    options.glyph_names = True  # the two masters are matched by name
    options.name_IDs = [0, 1, 2, 3, 4, 5, 6, 13, 14]
    options.hinting = False
    subsetter = Subsetter(options)
    subsetter.populate(unicodes=characters)
    subsetter.subset(font)


def make(source: Path, target: Path, pins: dict[str, int], weights: tuple[int, int]) -> None:
    # Between these two weights both fonts change evenly, so the ends are enough.
    document = DesignSpaceDocument()
    document.addAxis(
        AxisDescriptor(name="Weight", tag="wght", minimum=weights[0], default=weights[0], maximum=weights[1])
    )
    with tempfile.TemporaryDirectory() as folder:
        for weight in weights:
            font = instantiateVariableFont(TTFont(source, recalcTimestamp=False), {**pins, "wght": weight})
            subset(font, CHARACTERS)
            compose(font, LETTERS, keep_marks=True)
            end = f"{folder}/{weight}.ttf"
            font.save(end)
            document.addSource(SourceDescriptor(path=end, name=str(weight), location={"Weight": weight}))
        font, _, _ = build(document)
    font["post"].formatType = 3.0
    for table in ("STAT", "MVAR"):
        if table in font:
            del font[table]
    font.flavor = "woff2"
    font.save(target)
    print(f"{target.name}: {target.stat().st_size} bytes, {len(font.getGlyphOrder())} glyphs")


for name, out, pins, weights in FONTS:
    make(Path(sys.argv[1]) / name, Path(sys.argv[2]) / out, pins, weights)
