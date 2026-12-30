"""Build scripts/rift.ico (multi-size Windows icon) from the 512px render of
public/assets/favicon.svg.

The RIFT brand mark is the favicon: a dark navy rounded badge, a cream "R"
and a coral rift slash. scripts/rift-icon-512.png is rendered from
public/assets/favicon.svg with headless Chrome at 512x512 (transparent
background); this script downsamples it into a Windows .ico with the sizes
16/24/32/48/64/128/256 and writes a 256px PNG preview.

Usage:
    python scripts/make-icon.py
"""

from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "rift-icon-512.png"
ICO = ROOT / "rift.ico"
PREVIEW = ROOT / "rift-icon.png"
SIZES = [(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (24, 24), (16, 16)]


def main() -> None:
    image = Image.open(SOURCE).convert("RGBA")
    if image.size != (512, 512):
        image = image.resize((512, 512), Image.LANCZOS)
    preview = image.resize((256, 256), Image.LANCZOS)
    preview.save(PREVIEW, format="PNG")
    # Pillow builds every requested size from the largest image.
    image.save(ICO, format="ICO", sizes=SIZES)
    print(f"wrote {ICO} ({ICO.stat().st_size} bytes), sizes: {[w for w, _ in SIZES]}")
    print(f"wrote {PREVIEW} ({PREVIEW.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
