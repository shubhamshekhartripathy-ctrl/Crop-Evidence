#!/usr/bin/env bash
# Subset Noto Sans Devanagari / Noto Sans Oriya (400 + 700) to the glyphs the
# app actually uses, as .woff2 for offline precache (Phase 3, D7).
#
# Glyph inventory = union of en/hi/or catalog strings ∩ font cmap, PLUS:
#   ASCII printable, common punctuation, danda (U+0964/0965),
#   ZWJ/ZWNJ (U+200C/200D), Devanagari digits (U+0966-096F),
#   Odia digits (U+0B66-0B6F), Indian Rupee (U+20B9).
# The digit ranges are explicit because Intl.NumberFormat('hi-IN'/'or-IN')
# can emit native digits on mobile — missing them = tofu boxes offline.
#
# Requires: /tmp/venv with fonttools + brotli (pip install fonttools brotli),
#           curl, network access to raw.githubusercontent.com.
# Usage:    bash scripts/subset-fonts.sh
set -euo pipefail

PY="${VENV_PY:-/tmp/venv/bin/python}"
SRC_DIR="${SRC_DIR:-/tmp/fontsrc}"
OUT_DIR="$(cd "$(dirname "$0")/.." && pwd)/frontend/public/fonts"
I18N_DIR="$(cd "$(dirname "$0")/.." && pwd)/frontend/src/i18n"
mkdir -p "$SRC_DIR" "$OUT_DIR"

declare -A FONT_URLS=(
  [devanagari]="https://raw.githubusercontent.com/google/fonts/main/ofl/notosansdevanagari/NotoSansDevanagari%5Bwdth,wght%5D.ttf"
  [oriya]="https://raw.githubusercontent.com/google/fonts/main/ofl/notosansoriya/NotoSansOriya%5Bwdth,wght%5D.ttf"
)

echo "== 1/4 downloading variable TTFs =="
for name in devanagari oriya; do
  f="$SRC_DIR/$name-var.ttf"
  if [ ! -s "$f" ]; then
    curl -fsSL "${FONT_URLS[$name]}" -o "$f"
  fi
  echo "   $name: $(stat -c%s "$f") bytes"
done

echo "== 2/4 building glyph inventory from the i18n catalogs =="
"$PY" - "$I18N_DIR" "$SRC_DIR" <<'PYEOF'
import json, sys, pathlib
i18n, out = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
codes = set()
for name in ("en.json", "hi.json", "or.json"):
    data = json.loads((i18n / name).read_text(encoding="utf-8"))
    for key, val in data.items():
        if key == "__meta__" or not isinstance(val, str):
            continue
        codes.update(ord(ch) for ch in val)
# explicit additions (see header)
codes.update(range(0x20, 0x7F))            # ASCII printable
codes.update(ord(c) for c in "‐–—‘’“”·…")  # common punctuation
codes.update({0x0964, 0x0965})             # danda / double danda
codes.update({0x200C, 0x200D})             # ZWNJ / ZWJ
codes.update(range(0x0966, 0x0970))        # Devanagari digits
codes.update(range(0x0B66, 0x0B70))        # Odia digits
codes.add(0x20B9)                          # Indian Rupee
(out / "inventory.txt").write_text(
    ",".join(f"U+{c:04X}" for c in sorted(codes)), encoding="utf-8")
print(f"   {len(codes)} codepoints in shared inventory")
PYEOF

echo "== 3/4 instancing weights + subsetting =="
for name in devanagari oriya; do
  case "$name" in
    devanagari) PREFIX="NotoSansDevanagari" ;;
    oriya)      PREFIX="NotoSansOriya" ;;
  esac
  for pair in "400 Regular" "700 Bold"; do
    set -- $pair
    wght="$1"; label="$2"
    static="$SRC_DIR/$PREFIX-$label.ttf"
    "$PY" -m fontTools.varLib.instancer \
      "$SRC_DIR/$name-var.ttf" wght="$wght" wdth=100 \
      -o "$static" >/dev/null
    # intersect inventory with this font's cmap (missing codepoints are no-ops
    # for pyftsubset, but intersecting keeps the output deterministic)
    "$PY" - "$static" "$SRC_DIR/inventory.txt" "$SRC_DIR/$PREFIX-$label.unicodes" <<'PYEOF'
import sys
from fontTools.ttLib import TTFont
font_path, inv_path, out_path = sys.argv[1:4]
wanted = {int(x[2:], 16) for x in open(inv_path).read().split(",") if x}
cmap = TTFont(font_path).getBestCmap()
keep = sorted(wanted & set(cmap))
open(out_path, "w").write(",".join(f"U+{c:04X}" for c in keep))
print(f"   {font_path.split('/')[-1]}: {len(keep)} codepoints")
PYEOF
    "$PY" -m fontTools.subset "$static" \
      --unicodes-file="$SRC_DIR/$PREFIX-$label.unicodes" \
      --layout-features='*' \
      --flavor=woff2 \
      --output-file="$OUT_DIR/$PREFIX-$label.woff2"
    echo "   -> $OUT_DIR/$PREFIX-$label.woff2 ($(stat -c%s "$OUT_DIR/$PREFIX-$label.woff2") bytes)"
  done
done

echo "== 4/4 done =="
ls -la "$OUT_DIR"
