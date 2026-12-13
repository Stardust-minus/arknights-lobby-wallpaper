"""The game's own Vorbis audio, rewrapped from FSB5 into Ogg Vorbis without re-encoding.

FSB5 keeps Vorbis' audio packets ([uint16 size][packet] …) but drops the three headers. The identification and comment
headers are rebuilt (channels, rate, block sizes 256 / 2048). The setup header (codebooks) is looked up by the CRC32 the
FSB5 VORBISDATA chunk gives, in python-fsb5's table (vendor-fsb5/vorbis_headers.py, MIT; read as data with ast, never
imported). Granule positions come from each packet's block size (the mode bit of the packet, the modes read from the end
of the setup header); the last page's granule is the FSB5 sample count, which trims the last block to the exact sample.
"""
import ast
import struct
from pathlib import Path

FSB_FREQ = {1: 8000, 2: 11000, 3: 11025, 4: 16000, 5: 22050, 6: 24000, 7: 32000, 8: 44100, 9: 48000, 10: 96000}
VENDOR = Path(__file__).resolve().parent / 'vendor-fsb5' / 'vorbis_headers.py'
BLOCKSIZES = (8, 11)            # log2 of FMOD's Vorbis block sizes: 256 and 2048
SERIAL_BASE = 0x41524B00        # Ogg stream serial: this + the clip's index in the sorted list of exported clips


# ---- FSB5
def fsb5(raw):
    """Rate, channels, sample count, setup header CRC32 and the packet data of a single-sample FSB5 Vorbis blob."""
    ver, nsamp, shsize, ntsize, dsize, mode = struct.unpack_from('<6I', raw, 4)
    if raw[:4] != b'FSB5' or nsamp != 1 or mode != 15:
        raise ValueError(f'not a single Vorbis FSB5 sample ({raw[:4]!r}, {nsamp} samples, mode {mode})')
    base = 0x3C if ver == 1 else 0x40
    v, = struct.unpack_from('<Q', raw, base)
    more, rate, ch = v & 1, FSB_FREQ.get((v >> 1) & 0xF), ((v >> 5) & 1) + 1
    data_off, samples = ((v >> 7) & 0x7FFFFFF) * 16, (v >> 34) & 0x3FFFFFFF
    off, crc = base + 8, None
    while more:
        c, = struct.unpack_from('<I', raw, off)
        more, size, typ = c & 1, (c >> 1) & 0xFFFFFF, (c >> 25) & 0x7F
        body = raw[off + 4: off + 4 + size]
        if typ == 1:
            ch = body[0]
        elif typ == 2:
            rate, = struct.unpack_from('<I', body)
        elif typ == 11:
            crc, = struct.unpack_from('<I', body)
        off += 4 + size
    start = base + shsize + ntsize + data_off
    return {'rate': rate, 'channels': ch, 'samples': samples, 'crc': crc, 'data': raw[start: base + shsize + ntsize + dsize]}


def setup_headers():
    """python-fsb5's lookup {crc32: setup header bytes}, parsed as a literal."""
    if not VENDOR.is_file():
        return {}
    for node in ast.parse(VENDOR.read_text(encoding='utf-8')).body:
        if isinstance(node, ast.Assign) and getattr(node.targets[0], 'id', None) == 'lookup':
            return ast.literal_eval(node.value)
    return {}


# ---- Vorbis headers
def id_header(ch, rate, bs0=BLOCKSIZES[0], bs1=BLOCKSIZES[1]):
    return b'\x01vorbis' + struct.pack('<IBIiiiBB', 0, ch, rate, 0, 0, 0, bs0 | (bs1 << 4), 1)


def comment_header():
    vendor = b'FSB5 rewrap (game data, not re-encoded)'
    return b'\x03vorbis' + struct.pack('<I', len(vendor)) + vendor + struct.pack('<I', 0) + b'\x01'


class _BackBits:
    """Reads a buffer's bits from the last one backwards. Vorbis packs fields LSB first, so a field read this way comes
    out with its own value (its top bit is met first)."""

    def __init__(self, buf, pos=0):
        self.buf, self.n, self.pos = buf, len(buf) * 8, pos

    def left(self):
        return self.n - self.pos

    def read(self, k):
        v = 0
        for _ in range(k):
            i = self.n - 1 - self.pos
            v = (v << 1) | ((self.buf[i >> 3] >> (i & 7)) & 1)
            self.pos += 1
        return v


def mode_blockflags(setup):
    """Each mode's block flag, read from the end of the setup header without decoding the codebooks before it: after
    the framing bit come the modes (blockflag 1, windowtype 16, transformtype 16, mapping 8 bits), then their count − 1
    in 6 bits. The count is the longest run of plausible modes (zero window and transform types, mapping < 64) whose
    count field agrees — the approach of FFmpeg's libavcodec/vorbis_parser.c."""
    if setup[:7] != b'\x05vorbis':
        raise ValueError('not a Vorbis setup header')
    r = _BackBits(setup)
    framing = None
    while r.left() > 97:
        if r.read(1):
            framing = r.pos
            break
    if framing is None:
        raise ValueError('setup header: no framing bit')
    count = last = 0
    while r.left() >= 97:
        if r.read(8) > 63 or r.read(16) or r.read(16):
            break
        r.read(1)
        count += 1
        if count > 64:
            break
        if _BackBits(setup, r.pos).read(6) + 1 == count:
            last = count
    if not last:
        raise ValueError('setup header: no mode configuration found')
    r = _BackBits(setup, framing)
    flags = [0] * last
    for i in range(last - 1, -1, -1):
        r.read(40)
        flags[i] = r.read(1)
    return flags


def packet_blocksize(packet, flags, sizes):
    """The block size of an audio packet: its type bit (0), then the mode number in ilog(modes − 1) bits, LSB first."""
    if not packet or packet[0] & 1:
        raise ValueError('not an audio packet')
    bits = (len(flags) - 1).bit_length()
    mode = (packet[0] >> 1) & ((1 << bits) - 1)
    if mode >= len(flags):
        raise ValueError(f'mode {mode} of {len(flags)}')
    return sizes[flags[mode]]


# ---- Ogg pages
_T = []
for i in range(256):
    r = i << 24
    for _ in range(8):
        r = ((r << 1) ^ 0x04C11DB7) & 0xFFFFFFFF if r & 0x80000000 else (r << 1) & 0xFFFFFFFF
    _T.append(r)


def ogg_crc(data):
    c = 0
    for x in data:
        c = ((c << 8) & 0xFFFFFFFF) ^ _T[((c >> 24) ^ x) & 0xFF]
    return c


def page(packets, granule, serial, seq, flags):
    seg = b''.join(bytes([255] * (len(p) // 255) + [len(p) % 255]) for p in packets)
    assert len(seg) <= 255
    head = b'OggS' + struct.pack('<BBqIIIB', 0, flags, granule, serial, seq, 0, len(seg)) + seg
    body = head + b''.join(packets)
    return body[:22] + struct.pack('<I', ogg_crc(body)) + body[26:]


def rewrap(f, setup, serial):
    """(Ogg file bytes, packet count, granule of the last full block) for an fsb5() result and its setup header."""
    ch, rate, samples = f['channels'], f['rate'], f['samples']
    hdr = [id_header(ch, rate), comment_header(), setup]
    flags = mode_blockflags(setup)
    sizes = (1 << BLOCKSIZES[0], 1 << BLOCKSIZES[1])
    data, pos, pkts = f['data'], 0, []
    while pos + 2 <= len(data):
        n, = struct.unpack_from('<H', data, pos)
        if n == 0:
            break
        pkts.append(data[pos + 2: pos + 2 + n])
        pos += 2 + n
    gran, prev, g = [], 0, 0
    for p in pkts:
        bs = packet_blocksize(p, flags, sizes)
        g = g + (bs + prev) // 4 if prev else 0
        prev = bs
        gran.append(g)
    out, seq = [], 0
    out.append(page([hdr[0]], 0, serial, seq, 0x02)); seq += 1
    out.append(page(hdr[1:], 0, serial, seq, 0)); seq += 1
    cur, segs, size = [], 0, 0
    for i, p in enumerate(pkts):
        ns = len(p) // 255 + 1
        if cur and (segs + ns > 255 or size + len(p) > 8192):
            out.append(page(cur, gran[i - 1], serial, seq, 0)); seq += 1
            cur, segs, size = [], 0, 0
        cur.append(p); segs += ns; size += len(p)
    # the last page: end of stream, granule = the clip's length (trims the last block to the exact sample)
    out.append(page(cur, samples, serial, seq, 0x04))
    return b''.join(out), len(pkts), gran[-1]
