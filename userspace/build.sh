#!/bin/bash
# Cross-compile the PuppyRouter userspace. Usage: userspace/build.sh [component...]
set -eu
TOP=$(cd "$(dirname "$0")/.." && pwd); B=$TOP/build; U=$B/user; SRC=$B/src; OUT=$U/out
OW=$B/openwrt; export STAGING_DIR=$OW/staging_dir
T=$(echo $STAGING_DIR/toolchain-mips_24kc_gcc-*_musl)
export PATH=$T/bin:$PATH
H=mips-openwrt-linux-musl; CROSS=$H-
CFLAGS="-Os -mips32r2 -mtune=74kc -msoft-float -mno-branch-likely -fno-caller-saves -ffunction-sections -fdata-sections -fstack-protector-strong -D_FORTIFY_SOURCE=2 -fno-asynchronous-unwind-tables"
LDFLAGS="-static-libgcc -Wl,--gc-sections -Wl,-z,max-page-size=4096 -Wl,-z,relro"
mkdir -p $OUT/bin $U/log
fresh(){ rm -rf "$U/$1"; mkdir -p "$U/$1"; tar xf "$SRC"/$2 -C "$U/$1" --strip-components=1; cd "$U/$1"; }
put(){ install -m755 "$1" "$OUT/bin/$2"; ${CROSS}strip -s "$OUT/bin/$2"; }

b_busybox(){
  fresh busybox busybox-1.37.0.tar.bz2
  # OpenWrt carries the security fixes that postdate the 1.37.0 release
  for p in $OW/package/utils/busybox/patches/0*.patch $OW/package/utils/busybox/patches/10*.patch; do patch -sp1 < $p; done
  make -s allnoconfig >/dev/null 2>&1
  grep -v '^#' $TOP/userspace/busybox.applets | tr -s ' ' '\n' | grep . | while read -r o; do
    k=${o%%=*}; v=y; [ "$k" = "$o" ] || v=${o#*=}
    grep -qE "^(# )?CONFIG_$k[ =]" .config || { echo "warning: busybox has no option $k (or it is hidden)"; }
    sed -i -E "/^(# )?CONFIG_$k[ =]/d" .config; echo "CONFIG_$k=$v" >> .config
  done
  yes '' 2>/dev/null | make -s oldconfig >/dev/null 2>&1 || true
  grep -v '^#' $TOP/userspace/busybox.applets | tr -s ' ' '\n' | grep . | while read -r o; do k=${o%%=*}
    grep -qE "^CONFIG_$k=" .config || echo "warning: busybox option $k was not applied"; done
  make -s -j4 CROSS_COMPILE=$CROSS EXTRA_CFLAGS="$CFLAGS" EXTRA_LDFLAGS="$LDFLAGS" busybox
  put busybox_unstripped busybox; make -s CROSS_COMPILE=$CROSS EXTRA_CFLAGS="$CFLAGS" busybox.links; cp busybox.links $OUT/; }

b_dropbear(){
  fresh dropbear dropbear-2026.95.tar.bz2
  patch -sp1 < $OW/package/network/services/dropbear/patches/600-allow-blank-root-password.patch || true
  cp $TOP/userspace/dropbear.h localoptions.h
  ./configure --host=$H --disable-zlib --disable-pam --disable-lastlog --disable-utmp --disable-utmpx --disable-wtmp --disable-wtmpx --disable-loginfunc --disable-harden --enable-bundled-libtom CC=${CROSS}gcc CFLAGS="$CFLAGS" LDFLAGS="$LDFLAGS" >/dev/null
  make -s -j4 PROGRAMS="dropbear dbclient dropbearkey scp" MULTI=1 SCPPROGRESS=1
  put dropbearmulti dropbear; }

b_nl(){
  fresh libnl-tiny libnl-tiny-*.tar.zst
  for f in *.c; do ${CROSS}gcc $CFLAGS -D_GNU_SOURCE -fPIC -Iinclude -c $f -o ${f%.c}.o; done
  ${CROSS}ar rcs libnl-tiny.a *.o; }

b_hostapd(){
  fresh hostapd hostapd-*.tar.zst; cd hostapd
  cp $TOP/userspace/hostapd.config .config
  make -s -j4 CC=${CROSS}gcc EXTRA_CFLAGS="$CFLAGS -DCONFIG_LIBNL20 -D_GNU_SOURCE -I$U/libnl-tiny/include" LDFLAGS="$LDFLAGS -L$U/libnl-tiny" hostapd
  put hostapd hostapd; }

# Doom: id Software's engine through doomgeneric, with our own screen, sound and file parts
b_doom(){
  fresh doom doomgeneric-*.tar.gz; cd doomgeneric
  sed -i '/SDL_mixer.h/d' i_sound.c
  sed -i 's/^#define DEFAULT_RAM .*/#define DEFAULT_RAM 4/; s/^#define MIN_RAM .*/#define MIN_RAM 2/' i_system.c
  # use the data file in place, except where MIPS could not read it because of its alignment
  python3 - <<'PY'
s = open("w_wad.c").read()
for a, b in (("if (lump->wad_file->mapped != NULL)\n    {\n        // Memory mapped file, return", "if (lump->wad_file->mapped != NULL && !(lump->position & 3))\n    {\n        // Memory mapped file, return"),
             ("if (lump->wad_file->mapped != NULL)\n    {\n        // Memory-mapped file, so nothing", "if (lump->wad_file->mapped != NULL && !(lump->position & 3))\n    {\n        // Memory-mapped file, so nothing")):
    assert s.count(a) == 1
    s = s.replace(a, b)
open("w_wad.c", "w").write(s)
PY
  o=$(sed -n 's/^SRC_DOOM = //p' Makefile | sed 's/\.o/.c/g; s/doomgeneric_xlib.c//; s/w_file_stdc.c//')
  ${CROSS}gcc ${CFLAGS/-Os/-O2} -std=gnu11 -w -DNORMALUNIX -DLINUX -D_DEFAULT_SOURCE -DFEATURE_SOUND -DCMAP256 -DDOOMGENERIC_RESX=320 -DDOOMGENERIC_RESY=200 \
    -I. -o doom $o $TOP/src/doom/puppydoom.c $LDFLAGS -lm
  put doom doom; }

# only for the emulator: a Wi-Fi client to test the access point with
b_wpa_supplicant(){
  cd $U/hostapd/wpa_supplicant
  sed '/HOSTAPD_LOGGER\|NO_VLAN\|NO_ACCOUNTING\|NO_RADIUS/d' $TOP/userspace/hostapd.config > .config
  make -s -j4 CC=${CROSS}gcc EXTRA_CFLAGS="$CFLAGS -DCONFIG_LIBNL20 -D_GNU_SOURCE -I$U/libnl-tiny/include" LDFLAGS="$LDFLAGS -L$U/libnl-tiny" wpa_supplicant
  cp wpa_supplicant $U/wpa_supplicant; ${CROSS}strip $U/wpa_supplicant; }

b_swconfig(){
  rm -rf $U/swconfig; cp -r $OW/package/network/config/swconfig/src $U/swconfig; cd $U/swconfig
  python3 - <<'PY'
import re
s=open('cli.c').read()
s=s.replace('#include <uci.h>','#include <stdbool.h>')
s=re.sub(r'static void\nswconfig_load_uci.*?\n}\n','',s,flags=re.S)
s=re.sub(r'\tcase CMD_LOAD:.*?break;\n','',s,flags=re.S)
open('cli.c','w').write(s)
PY
  ${CROSS}gcc $CFLAGS -D_GNU_SOURCE -I$U/libnl-tiny/include -o swconfig cli.c swlib.c $LDFLAGS -L$U/libnl-tiny -lnl-tiny
  put swconfig swconfig; }

b_iptables(){
  fresh iptables iptables-1.8.10.tar.xz
  # keep only the matches and targets the kernel is built with
  mkdir ../ipt-keep.$$; for e in libxt_conntrack libxt_standard libxt_tcp libxt_udp libipt_icmp libxt_MASQUERADE libipt_MASQUERADE libxt_DNAT libipt_DNAT libipt_REDIRECT libipt_SNAT libxt_NAT libipt_REJECT libxt_REDIRECT; do mv extensions/$e.c ../ipt-keep.$$/ 2>/dev/null || true; done
  rm -f extensions/lib*.c extensions/libxt_*.man; mv ../ipt-keep.$$/*.c extensions/; rmdir ../ipt-keep.$$
  ./configure --host=$H --enable-static --disable-shared --disable-nftables --disable-ipv6 --disable-connlabel --disable-largefile --disable-devel CC="${CROSS}gcc -static-libgcc" CFLAGS="$CFLAGS" LDFLAGS="$LDFLAGS" >/dev/null
  make -s -j4 SUBDIRS="libiptc libxtables extensions iptables" >/dev/null
  put iptables/xtables-legacy-multi iptables; }

b_lua(){
  fresh lua lua-5.4.9.tar.gz; cd src
  rm luac.c; sed -i 's|#define LUA_ROOT\t.*|#define LUA_ROOT "/usr/"|; s|LUA_ROOT "share/lua/" LUA_VDIR "/"|LUA_ROOT "lib/lua/"|' luaconf.h; grep -E "LUA_ROOT|LUA_LDIR" luaconf.h
  ${CROSS}gcc $CFLAGS -std=gnu99 -DLUA_USE_POSIX -Wl,-E -o lua *.c $LDFLAGS -lm
  put lua lua; }

b_puppyd(){ ${CROSS}gcc $CFLAGS -std=gnu11 -Wall -Wextra -o $U/puppyd $TOP/src/puppyd.c $LDFLAGS -lcrypt && put $U/puppyd puppyd; }

run(){ if ( set -e; b_$1 ) > $U/log/$1.log 2>&1; then echo "ok   $1 $(stat -c %s $OUT/bin/$1 2>/dev/null || true)"; else echo "FAIL $1 (see $U/log/$1.log)"; return 1; fi; }
all="${*:-busybox dropbear nl hostapd swconfig iptables lua doom puppyd}"
case " $all " in *" nl "*) run nl; all=${all/nl/};; esac
rc=0; for c in $all; do run $c || rc=1; done; exit $rc
