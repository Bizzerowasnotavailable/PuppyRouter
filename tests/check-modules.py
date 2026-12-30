#!/usr/bin/env python3
"""Will every Wi-Fi module load? Resolve each symbol it needs, in load order, against the router's kernel."""
import glob, os, subprocess, sys
TOP = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NM = glob.glob(TOP + "/build/openwrt/staging_dir/toolchain-*/bin/mips-openwrt-linux-musl-nm")[0]
K = glob.glob(TOP + "/build/openwrt/build_dir/target-*/linux-ath79_tiny")[0]
R = TOP + "/build/rootfs/lib/modules/"
nm = lambda f: [l.split() for l in subprocess.run([NM, f], capture_output=True, text=True).stdout.splitlines()]
exports = lambda f: {s[-1][10:] for s in nm(f) if s[-1].startswith("__ksymtab_")}
have, missing, full = exports(glob.glob(K + "/linux-6.*/vmlinux")[0]), 0, {}
for p in glob.glob(K + "/**/*.ko", recursive=True):
    if "/ipkg-" not in p and ".pkgdir" not in p:
        full.setdefault(os.path.basename(p)[:-3].replace("-", "_"), p)
for m in open(R + "order").read().split():
    need = {s[-1] for s in nm(R + m + ".ko") if s[0] == "U"}
    missing += len(need - have)
    print(f"{m}: needs {len(need)} symbols, missing {sorted(need - have) or 'none'}")
    have |= exports(full[m])
sys.exit(missing > 0)
