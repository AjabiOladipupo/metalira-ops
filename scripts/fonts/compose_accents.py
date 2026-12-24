"""Adds ready-made accented letters to the fonts the PDFs embed (src/server/payroll/fonts).

Why: @react-pdf drops where a font puts a combining mark (it zeroes the height and scales the sideways
offset twice), so "Ọkẹ́" printed its accent after the letter. A Yoruba, Igbo or Hausa letter with a dot
below and a tone has no character of its own, so normalising the text can't help. Here each such letter
becomes one glyph, built from the font's own letter and mark at the font's own anchors, and a "ccmp"
ligature chosen for every way of typing it (NFC, NFD, or the marks the other way round).

- Letters: A to Z, a to z and the Hausa hooked ones, with a dot or a short line below and one tone or
  other mark above. Characters the font lacked but can build (ǹ and ḿ in Space Grotesk) are added too.
- Nothing already in the font is redrawn; widths and kerning of every other letter stay as they were.
- "mark" and "mkmk" go: the PDF library ignores what they say, and Space Grotesk's make it throw.

Both fonts are SIL OFL 1.1 with no reserved name, which allows changed copies under the same licence.
Run on the upstream files (a changed one is refused):
  pip install fonttools==4.60.1
  python scripts/fonts/compose_accents.py <folder with the upstream files> src/server/payroll/fonts
"""

import copy
import itertools
import string
import sys
import unicodedata
from pathlib import Path

from fontTools.otlLib.builder import buildLigatureSubstSubtable, buildLookup
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont

FILES = ["Inter-Regular", "Inter-SemiBold", "Inter-Bold", "SpaceGrotesk-Medium", "SpaceGrotesk-Bold"]
HOOKED = "ƁƊƘƳɓɗƙƴ"
LETTERS = string.ascii_uppercase + string.ascii_lowercase + HOOKED
DOT_BELOW, LINE_BELOW = "\u0323", "\u0329"
BELOW = ["", DOT_BELOW, LINE_BELOW]
ABOVE = ["", *"\u0300\u0301\u0302\u0303\u0304\u0307\u0308\u030c"]
DOTLESS = {"i": "\u0131", "j": "\u0237"}


def nfc(text):
    return unicodedata.normalize("NFC", text)


def compose(font: TTFont, letters: str = LETTERS, keep_marks: bool = False) -> tuple[int, int]:
    """Adds the letters to an open font. Browsers place marks well, so the web fonts keep "mark" and "mkmk"."""
    cmap, glyf, hmtx = dict(font.getBestCmap()), font["glyf"], font["hmtx"]
    if any(n.startswith("ng.") for n in font.getGlyphOrder()):
        raise SystemExit("This font already has the letters")

    def bounds(name):
        glyphs = font.getGlyphSet()
        pen = BoundsPen(glyphs)
        glyphs[name].draw(pen)
        return pen.bounds

    # Where the font's own anchors put a mark on a letter.
    anchors = []
    for lookup in font["GPOS"].table.LookupList.Lookup:
        for sub in lookup.SubTable:
            sub = getattr(sub, "ExtSubTable", sub)
            if sub.LookupType == 4:
                anchors.append(sub)

    def anchored(base, mark):
        for sub in anchors:
            if base in sub.BaseCoverage.glyphs and mark in sub.MarkCoverage.glyphs:
                record = sub.MarkArray.MarkRecord[sub.MarkCoverage.glyphs.index(mark)]
                at = sub.BaseArray.BaseRecord[sub.BaseCoverage.glyphs.index(base)].BaseAnchor[record.Class]
                if at is not None:
                    m = record.MarkAnchor
                    return at.XCoordinate - m.XCoordinate, at.YCoordinate - m.YCoordinate
        return None

    hooked = {cmap[ord(c)] for c in HOOKED if ord(c) in cmap}

    def placed(base, mark, below):
        at = anchored(base, mark)
        # A hooked letter's anchor is the plain letter's: the mark would run into the hook.
        if at is not None and (below or base not in hooked):
            return at
        # No anchor for this letter: centred on it, as far from it as on an "o" (or an "O").
        b, m = bounds(base), bounds(mark)
        model = cmap[ord("O" if b[3] > bounds(cmap[ord("x")])[3] * 1.15 else "o")]
        o, on = bounds(model), anchored(model, mark) or anchored(cmap[ord("o")], mark)
        dx = (b[0] + b[2]) / 2 - (m[0] + m[2]) / 2
        dy = on[1] + (min(0, b[1] - o[1]) if below else b[3] - o[3])
        return round(dx), round(dy)

    def add(name, glyph, width):
        font.setGlyphOrder([*font.getGlyphOrder(), name])
        glyf.glyphOrder = font.getGlyphOrder()
        glyf.glyphs[name] = glyph
        glyph.recalcBounds(glyf)
        hmtx[name] = (width, getattr(glyph, "xMin", 0))

    def encode(char, name):
        for table in font["cmap"].tables:
            if table.isUnicode():
                table.cmap[ord(char)] = name
        cmap[ord(char)] = name

    # The short line some Yoruba writing uses for the dot below: upright, where the dot goes.
    dot = cmap[ord(DOT_BELOW)]
    if ord(LINE_BELOW) not in cmap:
        x0, y0, x1, y1 = bounds(dot)
        half, middle, foot = (x1 - x0) * 0.36, (x0 + x1) / 2, y1 - (y1 - y0) * 1.5
        pen = TTGlyphPen(None)
        pen.moveTo((round(middle - half), round(y1)))
        for x, y in ((middle + half, y1), (middle + half, foot), (middle - half, foot)):
            pen.lineTo((round(x), round(y)))
        pen.closePath()
        add("ng.linebelow", pen.glyph(), 0)
        encode(LINE_BELOW, "ng.linebelow")
    line = cmap[ord(LINE_BELOW)]

    like = {}  # new glyph -> the letter it kerns as
    ligatures = {}
    for letter, below, above in itertools.product(letters, BELOW, ABOVE):
        if ord(letter) not in cmap or not (below or above):
            continue
        whole = nfc(letter + below + above)
        name = cmap.get(ord(whole)) if len(whole) == 1 else None
        if name is None:
            plain = cmap[ord(letter)]
            base = plain
            if above and letter in DOTLESS and ord(DOTLESS[letter]) in cmap:
                base = cmap[ord(DOTLESS[letter])]
            pen = TTGlyphPen(font.getGlyphSet())
            pen.addComponent(base, (1, 0, 0, 1, 0, 0))
            if below:
                at = placed(base, dot, True)
                pen.addComponent(dot if below == DOT_BELOW else line, (1, 0, 0, 1, *at))
            if above:
                mark = cmap[ord(above)]
                if letter.isupper() and f"{mark}.case" in glyf.glyphs:
                    mark += ".case"
                pen.addComponent(mark, (1, 0, 0, 1, *placed(base, mark, False)))
            name = "ng." + "_".join(f"{ord(c):04X}" for c in letter + below + above)
            add(name, pen.glyph(), hmtx[plain][0])
            like[name] = plain
            if len(whole) == 1:
                encode(whole, name)
        marks = [m for m in (below, above) if m]
        ways = {letter + "".join(p) for p in itertools.permutations(marks)}
        ways |= {nfc(letter + m) + "".join(x for x in marks if x != m) for m in marks}
        for way in ways:
            if len(way) > 1 and all(ord(c) in cmap for c in way):
                ligatures[tuple(cmap[ord(c)] for c in way)] = name

    # The new lookup goes first, so it sees the letters as typed; the others move up by one.
    gsub = font["GSUB"].table
    font["GSUB"].ensureDecompiled(recurse=True)
    lookups = gsub.LookupList.Lookup
    seen = set()

    def move_up(node):
        if isinstance(node, (list, tuple)):
            for v in node:
                move_up(v)
        elif hasattr(node, "__dict__") and id(node) not in seen:
            seen.add(id(node))
            if isinstance(getattr(node, "LookupListIndex", None), int):
                node.LookupListIndex += 1
            for v in list(vars(node).values()):
                move_up(v)

    for lookup in lookups:
        move_up(lookup.SubTable)
    lookups.insert(0, buildLookup([buildLigatureSubstSubtable(ligatures)]))
    gsub.LookupList.LookupCount = len(lookups)
    for feature in {id(r.Feature): r for r in gsub.FeatureList.FeatureRecord}.values():
        own = [0] if feature.FeatureTag == "ccmp" else []
        feature.Feature.LookupListIndex = own + [i + 1 for i in feature.Feature.LookupListIndex]
        feature.Feature.LookupCount = len(feature.Feature.LookupListIndex)
    ccmp = {i for i, r in enumerate(gsub.FeatureList.FeatureRecord) if r.FeatureTag == "ccmp"}
    for script in gsub.ScriptList.ScriptRecord:
        systems = [script.Script.DefaultLangSys, *(r.LangSys for r in script.Script.LangSysRecord)]
        for system in filter(None, systems):
            assert ccmp & set(system.FeatureIndex), f"{script.ScriptTag} has no ccmp"

    # The new letters kern as the plain ones do.
    gpos = font["GPOS"].table
    for lookup in gpos.LookupList.Lookup:
        for sub in lookup.SubTable:
            sub = getattr(sub, "ExtSubTable", sub)
            if sub.LookupType != 2:
                continue
            if sub.Format == 1:
                sets = dict(zip(sub.Coverage.glyphs, sub.PairSet))
                sets.update({new: copy.deepcopy(sets[old]) for new, old in like.items() if old in sets})
                for pairs in sets.values():
                    records = {r.SecondGlyph: r for r in pairs.PairValueRecord}
                    for new, old in like.items():
                        if old in records:
                            records[new] = copy.copy(records[old])
                            records[new].SecondGlyph = new
                    pairs.PairValueRecord = sorted(records.values(), key=lambda r: font.getGlyphID(r.SecondGlyph))
                    pairs.PairValueCount = len(records)
                sub.Coverage.glyphs = sorted(sets, key=font.getGlyphID)
                sub.PairSet = [sets[g] for g in sub.Coverage.glyphs]
                sub.PairSetCount = len(sub.PairSet)
            else:
                covered = set(sub.Coverage.glyphs)
                covered |= {new for new, old in like.items() if old in covered}
                sub.Coverage.glyphs = sorted(covered, key=font.getGlyphID)
                for classes in (sub.ClassDef1.classDefs, sub.ClassDef2.classDefs):
                    classes.update({new: classes[old] for new, old in like.items() if old in classes})
    for record in gpos.FeatureList.FeatureRecord:
        if not keep_marks and record.FeatureTag in ("mark", "mkmk"):
            record.Feature.LookupListIndex, record.Feature.LookupCount = [], 0

    kinds = font["GDEF"].table.GlyphClassDef.classDefs
    kinds.update({name: 1 for name in like})
    if "ng.linebelow" in glyf.glyphs:
        kinds["ng.linebelow"] = 3
    if "DSIG" in font:
        del font["DSIG"]
    return len(like), len(ligatures)


if __name__ == "__main__":
    for f in FILES:
        upstream = TTFont(Path(sys.argv[1]) / f"{f}.ttf", recalcTimestamp=False)
        added, ways = compose(upstream)
        upstream.save(Path(sys.argv[2]) / f"{f}.ttf")
        print(f"{f}: {added} letters added, {ways} ways of typing them")
