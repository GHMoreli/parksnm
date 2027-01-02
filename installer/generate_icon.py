import os
import shutil
import struct
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ICO_PATH = os.path.join(ROOT, 'assets', 'parksnm.ico')
PNG_OUT = os.path.join(ROOT, 'assets', 'parksnm.png')
WEB_PUBLIC = os.path.join(ROOT, 'web', 'public')


def _paeth(a: int, b: int, c: int) -> int:
    p = a + b - c
    pa = abs(p - a)
    pb = abs(p - b)
    pc = abs(p - c)
    if pa <= pb and pa <= pc:
        return a
    if pb <= pc:
        return b
    return c


def _decode_rgba_png(png_bytes: bytes) -> tuple[int, int, bytearray]:
    assert png_bytes[:8] == b'\x89PNG\r\n\x1a\n', 'Invalid PNG signature'
    pos = 8
    w = h = 0
    bit_depth = color_type = 0
    idat = bytearray()
    plte = b''
    trns = b''
    while pos < len(png_bytes):
        length = struct.unpack('>I', png_bytes[pos:pos + 4])[0]
        ctype = png_bytes[pos + 4:pos + 8]
        chunk = png_bytes[pos + 8:pos + 8 + length]
        pos += 12 + length
        if ctype == b'IHDR':
            w, h, bit_depth, color_type, _, _, _ = struct.unpack('>IIBBBBB', chunk)
        elif ctype == b'PLTE':
            plte = chunk
        elif ctype == b'tRNS':
            trns = chunk
        elif ctype == b'IDAT':
            idat.extend(chunk)
        elif ctype == b'IEND':
            break

    raw = zlib.decompress(bytes(idat))
    channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[color_type]
    bpp = max(1, (channels * bit_depth + 7) // 8)
    stride = w * bpp
    recon = bytearray(h * stride)
    src = 0
    for y in range(h):
        ftype = raw[src]
        src += 1
        row = bytearray(raw[src:src + stride])
        src += stride
        prev = recon[(y - 1) * stride:y * stride] if y > 0 else bytes(stride)
        if ftype == 1:
            for i in range(bpp, stride):
                row[i] = (row[i] + row[i - bpp]) & 0xFF
        elif ftype == 2:
            for i in range(stride):
                row[i] = (row[i] + prev[i]) & 0xFF
        elif ftype == 3:
            for i in range(stride):
                left = row[i - bpp] if i >= bpp else 0
                row[i] = (row[i] + ((left + prev[i]) >> 1)) & 0xFF
        elif ftype == 4:
            for i in range(stride):
                left = row[i - bpp] if i >= bpp else 0
                up = prev[i]
                upleft = prev[i - bpp] if i >= bpp else 0
                row[i] = (row[i] + _paeth(left, up, upleft)) & 0xFF
        recon[y * stride:(y + 1) * stride] = row

    rgba = bytearray(w * h * 4)
    if color_type == 6 and bit_depth == 8:
        rgba[:] = recon
    elif color_type == 2 and bit_depth == 8:
        for i in range(w * h):
            rgba[i * 4:i * 4 + 3] = recon[i * 3:i * 3 + 3]
            rgba[i * 4 + 3] = 255
    elif color_type == 3 and bit_depth == 8:
        for i in range(w * h):
            idx = recon[i]
            rgba[i * 4:i * 4 + 3] = plte[idx * 3:idx * 3 + 3]
            rgba[i * 4 + 3] = trns[idx] if idx < len(trns) else 255
    elif color_type == 4 and bit_depth == 8:
        for i in range(w * h):
            g = recon[i * 2]
            a = recon[i * 2 + 1]
            rgba[i * 4:i * 4 + 4] = bytes((g, g, g, a))
    else:
        raise ValueError(f'Unsupported PNG format: color_type={color_type} bit_depth={bit_depth}')
    return w, h, rgba


def _rgba_to_win32_dib(w: int, h: int, rgba: bytes | bytearray) -> bytes:
    # BITMAPINFOHEADER (40 bytes), height = 2*h (XOR + AND mask), 32-bit BGRA bottom-up
    and_row_bytes = ((w + 31) // 32) * 4
    xor_size = w * h * 4
    and_size = and_row_bytes * h
    header = struct.pack(
        '<IIIHHIIIIII',
        40,          # biSize
        w,           # biWidth
        h * 2,       # biHeight (includes 1bpp AND mask)
        1,           # biPlanes = 1
        32,          # biBitCount = 32
        0,           # biCompression = BI_RGB
        xor_size + and_size,
        0,
        0,
        0,
        0,
    )
    xor_buf = bytearray(xor_size)
    and_buf = bytearray(and_size)
    for y in range(h):
        src_y = h - 1 - y  # bottom-up
        for x in range(w):
            si = (src_y * w + x) * 4
            di = (y * w + x) * 4
            r, g, b, a = rgba[si], rgba[si + 1], rgba[si + 2], rgba[si + 3]
            xor_buf[di:di + 4] = bytes((b, g, r, a))
            if a < 16:
                byte_idx = y * and_row_bytes + (x // 8)
                and_buf[byte_idx] |= (0x80 >> (x % 8))
    return header + bytes(xor_buf) + bytes(and_buf)


def _build_maximized_transparent_icon() -> bytes | None:
    """Crops web/public/parksnm-mark.png to its exact bbox and centers it at 98% span on transparent canvas."""
    mark_path = os.path.join(WEB_PUBLIC, 'parksnm-mark.png')
    if not os.path.isfile(mark_path):
        return None
    try:
        from io import BytesIO
        from PIL import Image
    except Exception:
        return None

    size = 512
    canvas = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    mark = Image.open(mark_path).convert('RGBA')
    bbox = mark.getbbox()
    if bbox:
        mark = mark.crop(bbox)
    target_span = int(round(size * 0.98))
    scale = min(target_span / max(1, mark.width), target_span / max(1, mark.height))
    nw = max(1, int(round(mark.width * scale)))
    nh = max(1, int(round(mark.height * scale)))
    mark_resized = mark.resize((nw, nh), Image.Resampling.LANCZOS)
    ox = (size - nw) // 2
    oy = (size - nh) // 2
    canvas.alpha_composite(mark_resized, (ox, oy))

    os.makedirs(os.path.dirname(PNG_OUT), exist_ok=True)
    canvas.resize((256, 256), Image.Resampling.LANCZOS).save(PNG_OUT, format='PNG')
    os.makedirs(os.path.dirname(ICO_PATH), exist_ok=True)
    canvas.save(
        ICO_PATH,
        format='ICO',
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )
    buf = BytesIO()
    canvas.resize((256, 256), Image.Resampling.LANCZOS).save(buf, format='PNG')
    return buf.getvalue()


def main():
    _build_maximized_transparent_icon()
    raw = open(ICO_PATH, 'rb').read()
    reserved, typ, count = struct.unpack_from('<HHH', raw, 0)
    assert reserved == 0 and typ == 1 and count >= 1, 'Invalid source ICO'

    frames_by_size: dict[int, bytes] = {}
    for i in range(count):
        w, h, _, _, _, _, size, offset = struct.unpack_from('<BBBBHHII', raw, 6 + i * 16)
        dim = w or 256
        frames_by_size[dim] = raw[offset:offset + size]

    # Save clean 128x128 (or 256x256) PNG for Linux & Web favicon
    png_128 = frames_by_size.get(128) or frames_by_size.get(256)
    if png_128 and png_128[:8] == b'\x89PNG\r\n\x1a\n':
        with open(PNG_OUT, 'wb') as f:
            f.write(png_128)

    ico_entries: list[tuple[int, int, bytes]] = []
    for sz in (16, 32, 48, 64, 128):
        blob = frames_by_size.get(sz)
        if not blob:
            continue
        if blob[:8] == b'\x89PNG\r\n\x1a\n':
            w, h, rgba = _decode_rgba_png(blob)
            dib = _rgba_to_win32_dib(w, h, rgba)
            ico_entries.append((w, h, dib))
        else:
            ico_entries.append((sz, sz, blob))

    if 256 in frames_by_size:
        ico_entries.append((256, 256, frames_by_size[256]))

    out_header = struct.pack('<HHH', 0, 1, len(ico_entries))
    dir_offset = 6 + 16 * len(ico_entries)
    dir_entries = bytearray()
    payloads = bytearray()

    for w, h, data_blob in ico_entries:
        bw = 0 if w >= 256 else w
        bh = 0 if h >= 256 else h
        dir_entries.extend(
            struct.pack(
                '<BBBBHHII',
                bw,
                bh,
                0,   # bColorCount
                0,   # bReserved
                1,   # wPlanes MUST be 1 for Win32
                32,  # wBitCount = 32
                len(data_blob),
                dir_offset + len(payloads),
            )
        )
        payloads.extend(data_blob)

    final_ico = out_header + bytes(dir_entries) + bytes(payloads)
    with open(ICO_PATH, 'wb') as f:
        f.write(final_ico)

    os.makedirs(WEB_PUBLIC, exist_ok=True)
    shutil.copy2(ICO_PATH, os.path.join(WEB_PUBLIC, 'favicon.ico'))
    if os.path.isfile(PNG_OUT):
        shutil.copy2(PNG_OUT, os.path.join(WEB_PUBLIC, 'favicon.png'))

    print(f'ICON_GENERATED_OK entries={len(ico_entries)} bytes={len(final_ico)}')


if __name__ == '__main__':
    main()
