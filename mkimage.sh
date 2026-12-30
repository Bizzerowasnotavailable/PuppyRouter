#!/bin/bash
# Assemble the root filesystem and the flashable images from what was built.
set -eu
TOP=$(cd "$(dirname "$0")" && pwd); B=$TOP/build; OW=$B/openwrt; U=$B/user/out; OUT=$TOP/out
VERSION=$(cat $TOP/VERSION); HOST=$OW/staging_dir/host/bin
T=$(echo $OW/staging_dir/toolchain-mips_24kc_gcc-*_musl); CROSS=$T/bin/mips-openwrt-linux-musl-
export STAGING_DIR=$OW/staging_dir
KDIR=$(echo $OW/build_dir/target-mips_24kc_musl/linux-ath79_tiny); LINUX=$(echo $KDIR/linux-6.*)
I=$B/image R=$B/rootfs MODS="ath9k cmac" KMODS=$KDIR
# "mkimage.sh wifitest" makes a variant for the emulator, with simulated radios and a Wi-Fi client
[ "${1:-}" != wifitest ] || { I=$B/image-wifi R=$B/rootfs-wifi MODS="mac80211_hwsim cmac" KMODS=$(echo $B/ow-malta/build_dir/target-*/linux-malta_be); }
rm -rf $R $I; mkdir -p $R $I $OUT

# --- files
cp -a $TOP/rootfs/. $R/
mkdir -p $R/{sbin,bin,lib/modules,lib/firmware,usr/sbin,usr/bin,root/bin,proc,sys,dev,tmp,mnt,rom,overlay}
install -m755 $U/bin/busybox $R/bin/busybox
while read -r l; do [ -e "$R$l" ] || ln -s /bin/busybox "$R$l"; done < $U/busybox.links
for x in puppyd swconfig hostapd; do install -m755 $U/bin/$x $R/usr/sbin/$x; done
install -m755 $U/bin/iptables $R/usr/sbin/xtables; ln -sf xtables $R/usr/sbin/iptables; ln -sf xtables $R/usr/sbin/iptables-save
install -m755 $U/bin/lua $R/usr/bin/lua; install -m755 $U/bin/doom $R/usr/bin/doom
install -m755 $U/bin/dropbear $R/usr/sbin/dropbear
for x in dropbearkey ssh dbclient scp; do ln -sf ../sbin/dropbear $R/usr/bin/$x; done
install -m755 $T/lib/libc.so $R/lib/libc.so; ${CROSS}strip -s $R/lib/libc.so; ln -sf libc.so $R/lib/ld-musl-mips-sf.so.1
ln -sf /tmp/hosts $R/etc/hosts; ln -sf /tmp/resolv.conf $R/etc/resolv.conf; ln -sf /proc/mounts $R/etc/mtab; ln -sf /tmp $R/var; ln -sf /tmp $R/run
echo "PuppyRouter $VERSION" > $R/etc/puppy-release
echo "BUILD_TIME=${SOURCE_DATE_EPOCH:-$(git -C $TOP log -1 --format=%ct 2>/dev/null || date +%s)}" > $R/etc/puppy-release.d

# --- nothing may need a library that is not on board
find $R -type f -perm -100 | while read -r f; do
	${CROSS}readelf -d "$f" 2>/dev/null | sed -n 's/.*NEEDED.*\[\(.*\)\]/\1/p' | while read -r l; do
		[ -e "$R/lib/$l" ] || { echo "error: $f needs $l" >&2; exit 1; }
	done
done

# --- Wi-Fi modules, listed in the order they must be loaded
python3 - "$KMODS" "$R/lib/modules" $MODS <<'PY'
import glob, os, re, shutil, subprocess, sys
kdir, dst, *want = sys.argv[1:]
found = {}
for p in glob.glob(kdir + "/**/*.ko", recursive=True):
    if "/ipkg-" in p or "/.pkgdir" in p or "/packages/" in p: continue
    found.setdefault(os.path.basename(p)[:-3].replace("-", "_"), p)
order = []
def add(n):
    n = n.replace("-", "_")
    if n in order: return
    if n not in found: sys.exit(f"module {n} was not built")
    d = open(found[n], "rb").read()
    m = re.search(rb"\0depends=([^\0]*)\0", b"\0" + d)
    for x in filter(None, (m.group(1).decode() if m else "").split(",")): add(x)
    order.append(n)
for w in want: add(w)
for n in order: shutil.copy(found[n], f"{dst}/{n}.ko")
open(dst + "/order", "w").write("\n".join(order) + "\n")
print("modules:", " ".join(order))
PY
for m in $R/lib/modules/*.ko; do CROSS=$CROSS NM=${CROSS}nm OBJCOPY=${CROSS}objcopy STRIP="${CROSS}strip -g" sh $OW/scripts/strip-kmod.sh $m; done
cp $(find $OW/build_dir -name regulatory.db -not -path '*/ipkg-*' | head -1) $R/lib/firmware/

[ "${1:-}" != wifitest ] || install -m755 $B/user/wpa_supplicant $R/usr/sbin/wpa_supplicant

# --- kernel + device tree
${CROSS}objcopy -O binary -R .reginfo -R .notes -R .note -R .comment -R .mdebug -R .note.gnu.build-id -S $LINUX/vmlinux $I/kernel
D=$OW/target/linux/ath79/dts
${CROSS}cpp -nostdinc -x assembler-with-cpp -undef -D__DTS__ -I$D -I$LINUX/include -I$LINUX/arch/mips/boot/dts $D/ar9341_tplink_tl-wr841-v8.dts -o $I/dts
$LINUX/scripts/dtc/dtc -q -I dts -O dtb -o $I/dtb $I/dts
cat $I/dtb >> $I/kernel
$HOST/lzma e $I/kernel -lc1 -lp2 -pb2 $I/kernel.lzma

# --- squashfs
$HOST/mksquashfs4 $R $I/root.squashfs -nopad -noappend -root-owned -comp xz -Xpreset 9 -Xe -Xlc 0 -Xlp 2 -Xpb 2 -b 256k \
	-p '/dev/console c 600 0 0 5 1' -p '/tmp m 1777 0 0' -p '/etc/shadow m 600 0 0' -processors 4 >/dev/null

# --- TP-Link images
fw(){ $HOST/mktplinkfw -H 0x08410008 -W 0x1 -F 4Mlzma -N PuppyRouter -V "$VERSION" -m 1 -k $I/kernel.lzma -r $I/root.squashfs -j -X 0x40000 -a 0x4 "$@" > $I/log 2>&1 || { cat $I/log; exit 1; }; }
if [ "${1:-}" = wifitest ]; then fw -s -o $B/wifitest.bin; exit; fi
fw -o $OUT/puppyrouter-$VERSION-wr841nd-v8-factory.bin
fw -s -o $OUT/puppyrouter-$VERSION-wr841nd-v8-upgrade.bin
(cd $OUT && sha256sum puppyrouter-$VERSION-*.bin > SHA256SUMS)
k=$(stat -c %s $I/kernel.lzma); r=$(stat -c %s $I/root.squashfs)
echo "kernel $((k/1024)) KB + files $((r/1024)) KB; about $(((3997696-512-k-r)/1024)) KB left for storage"
for f in $OUT/puppyrouter-$VERSION-*.bin; do python3 $TOP/tests/check-image.py $f > $I/check.txt || { cat $I/check.txt; exit 1; }; done
ls -l $OUT
