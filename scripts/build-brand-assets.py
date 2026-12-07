"""Build the desktop icon and NSIS artwork from the approved BudingCat tile."""
import struct
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ICONS = Path(__file__).resolve().parents[1] / "src-tauri" / "icons"
SIZES = {
    "32x32.png": 32,
    "128x128.png": 128,
    "128x128@2x.png": 256,
    "256x256.png": 256,
    "icon.png": 512,
}

def draw_tray_cat() -> Image.Image:
    """Render a white, cut-out face that stays legible at 16 pixels."""
    canvas = Image.new("RGBA", (256, 256))
    draw = ImageDraw.Draw(canvas)
    white = (255, 255, 255, 255)
    cutout = (0, 0, 0, 0)
    draw.polygon([(48, 117), (44, 39), (52, 31), (100, 74), (99, 109)], fill=white)
    draw.polygon([(208, 117), (212, 39), (204, 31), (156, 74), (157, 109)], fill=white)
    draw.rounded_rectangle((35, 66, 221, 209), radius=63, fill=white)
    draw.ellipse((71, 110, 109, 148), fill=cutout)
    draw.ellipse((147, 110, 185, 148), fill=cutout)
    draw.ellipse((78, 111, 89, 122), fill=white)
    draw.ellipse((154, 111, 165, 122), fill=white)
    draw.polygon([(117, 154), (139, 154), (128, 166)], fill=cutout)
    draw.arc((103, 149, 129, 180), 15, 145, fill=cutout, width=7)
    draw.arc((127, 149, 153, 180), 35, 165, fill=cutout, width=7)
    return canvas.resize((64, 64), Image.Resampling.LANCZOS)

def encode_ico_dib_bmp(img: Image.Image) -> bytes:
    """Encode an RGBA PIL image as a 32-bit ICO DIB (BITMAPINFOHEADER + BGRA bottom-up + AND mask)."""
    rgba = img.convert("RGBA")
    w, h = rgba.size
    pixels = rgba.load()

    # BITMAPINFOHEADER (40 bytes); biHeight = h * 2 (XOR + AND masks)
    header = struct.pack(
        "<IiiHHIIiiII",
        40,
        w,
        h * 2,
        1,
        32,
        0,
        w * h * 4,
        0,
        0,
        0,
        0,
    )

    xor_rows = bytearray()
    for y in range(h - 1, -1, -1):
        for x in range(w):
            r, g, b, a = pixels[x, y]
            xor_rows.extend((b, g, r, a))

    # 1-bit AND mask, rows padded to 32-bit boundary
    and_row_bytes = ((w + 31) // 32) * 4
    and_mask = bytearray(and_row_bytes * h)
    for y in range(h - 1, -1, -1):
        row_idx = (h - 1 - y) * and_row_bytes
        for x in range(w):
            a = pixels[x, y][3]
            if a < 16:
                and_mask[row_idx + (x // 8)] |= 0x80 >> (x % 8)

    return header + bytes(xor_rows) + bytes(and_mask)


def encode_png_bytes(img: Image.Image) -> bytes:
    buf = BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def build_ico(master_win: Image.Image, sizes: list[int], out_path: str) -> None:
    entries = []
    for sz in sizes:
        resized = master_win.resize((sz, sz), Image.Resampling.LANCZOS)
        if sz >= 256:
            data = encode_png_bytes(resized)
        else:
            data = encode_ico_dib_bmp(resized)
        entries.append((sz, data))

    header = struct.pack("<HHH", 0, 1, len(entries))
    dir_entries = bytearray()
    offset = 6 + 16 * len(entries)
    blobs = bytearray()
    for sz, data in entries:
        b_dim = 0 if sz >= 256 else sz
        dir_entries.extend(
            struct.pack("<BBBBHHII", b_dim, b_dim, 0, 0, 1, 32, len(data), offset)
        )
        offset += len(data)
        blobs.extend(data)

    with open(out_path, "wb") as f:
        f.write(header + bytes(dir_entries) + bytes(blobs))

def installer_image(art: Image.Image, size: tuple[int, int], side: bool) -> Image.Image:
    width, height = size
    image = Image.new("RGBA", size, "#fff3e5")
    draw = ImageDraw.Draw(image)
    icon_size = 114 if side else 48
    logo = art.resize((icon_size, icon_size), Image.Resampling.LANCZOS)
    try:
        font = ImageFont.truetype("DejaVuSans-Bold.ttf", 20 if side else 15)
    except OSError:
        font = ImageFont.load_default(size=20 if side else 15)
    x = (width - icon_size) // 2 if side else width - icon_size - 7
    y = 49 if side else (height - icon_size) // 2
    image.alpha_composite(logo, (x, y))
    if side:
        draw.text((width // 2, 184), "BudingCat", font=font, fill="#482d22", anchor="mm")
        draw.rounded_rectangle((51, 217, 112, 222), radius=2, fill="#d89668")
    else:
        draw.text((9, height // 2), "BudingCat", font=font, fill="#482d22", anchor="lm")
    return image.convert("RGB")

def main() -> None:
    source = Image.open(ICONS / "source-artwork.png").convert("RGBA")
    if source.width != source.height or source.getpixel((0, 0))[3] != 0:
        raise ValueError("Use a square RGBA app tile with transparent corners")
    master = source.resize((1024, 1024), Image.Resampling.LANCZOS)
    for name, side in SIZES.items():
        master.resize((side, side), Image.Resampling.LANCZOS).save(ICONS / name, optimize=True)
    draw_tray_cat().save(ICONS / "tray-icon.png", optimize=True)
    build_ico(master, [16, 24, 32, 48, 64, 128, 256], str(ICONS / "icon.ico"))
    master.save(ICONS / "icon.icns")
    installer_image(master, (150, 57), side=False).save(ICONS / "nsis-header.bmp")
    installer_image(master, (164, 314), side=True).save(ICONS / "nsis-sidebar.bmp")

if __name__ == "__main__":
    main()
