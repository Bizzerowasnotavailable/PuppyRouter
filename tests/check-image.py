#!/usr/bin/env python3
"""Check the structure of a TL-WR841N/ND v8 image.   usage: check-image.py IMAGE [OFFICIAL_IMAGE]"""
import hashlib, lzma, struct, sys

def parse(path):
    d = open(path, "rb").read()
    v, vendor, ver, hwid, hwrev, region = struct.unpack(">I24s36sIII", d[:76])
    load, entry, total, kofs, klen, rofs, rlen, bofs, blen = struct.unpack(">9I", d[116:152])
    key = bytes.fromhex("dcd73aa5c39598fbddf9e7f40eae4738")
    k = d[kofs:kofs + klen]
    raw = lzma.LZMADecompressor(lzma.FORMAT_ALONE).decompress(k)
    first = next(w for (w,) in struct.iter_unpack(">I", raw[:8192]) if w)  # after a stretch of no-ops
    i = raw.rfind(b"\xd0\x0d\xfe\xed")
    r = d[rofs:]
    return dict(size=len(d), version=v, hwid=hex(hwid), hwrev=hwrev, load=hex(load), entry=hex(entry), total=total, kernel=(kofs, klen), rootfs=(rofs, rlen), boot=(bofs, blen),
                md5=hashlib.md5(d[:76] + key + d[92:]).digest() == d[76:92] , lzma_props=k[:1].hex(), dictionary=struct.unpack("<I", k[1:5])[0], unpacked=len(raw),
                first_instruction=f"{first:08x}" + (f" (jump to {0x80000000 | (first & 0x3ffffff) << 2:#x})" if first >> 26 == 2 else ""),
                dtb=(i, struct.unpack(">I", raw[i + 4:i + 8])[0]) if i >= 0 else None, model=b"tplink,tl-wr841-v8" in raw,
                squashfs=(r[:4], struct.unpack("<I", r[12:16])[0], struct.unpack("<H", r[20:22])[0], struct.unpack("<Q", r[40:48])[0]))

a = parse(sys.argv[1])
b = parse(sys.argv[2]) if len(sys.argv) > 2 else {}
for k in a: print(f"{k:18} {str(a[k]):44} {b.get(k, '')}")
ok = (a["hwid"] == "0x8410008" and a["hwrev"] == 1 and a["load"] == a["entry"] == "0x80060000" and a["md5"] and a["boot"] == (0, 0) and a["kernel"][0] == 512
      and "jump" in a["first_instruction"] and a["model"] and a["dtb"][0] + a["dtb"][1] == a["unpacked"] and a["squashfs"][0] in (b"hsqs", b"sqsh")
      and 0x20000 + a["rootfs"][0] + a["squashfs"][3] < 0x3f0000 - 5 * 65536 and a["size"] <= 0x3d0000)
print("OK" if ok else "BAD IMAGE")
sys.exit(not ok)
