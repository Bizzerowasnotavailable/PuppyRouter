#!/bin/bash
# Build PuppyRouter from scratch on x86_64 Linux.
#   ./build.sh             everything
#   ./build.sh STEP...     toolchain | kernel | user | image | testkernel
# Host needs: git gcc g++ make gawk patch perl python3 rsync flex bison unzip wget curl zstd xz bzip2 file, ncurses headers
set -euo pipefail
TOP=$(cd "$(dirname "$0")" && pwd); B=$TOP/build; . $TOP/versions
mkdir -p $B/dl $B/src; [ -d $B/tools/root/usr/bin ] && export PATH=$B/tools/root/usr/bin:$PATH LD_LIBRARY_PATH=$B/tools/root/usr/lib
J=${JOBS:-$(nproc)}
fetch(){ # file url sha256
	[ -f "$1" ] && echo "$3  $1" | sha256sum -c --quiet 2>/dev/null && return
	curl -fL --retry 3 -o "$1.part" "$2" && echo "$3  $1.part" | sha256sum -c --quiet && mv "$1.part" "$1"; }

# Reuse OpenWrt's prebuilt compiler and host tools instead of building them (saves hours).
toolchain(){
	base=https://downloads.openwrt.org/releases/$OPENWRT/targets/ath79/tiny
	fetch $B/dl/$SDK $base/$SDK $SDK_SHA; fetch $B/dl/$IB $base/$IB $IB_SHA
	[ -d $B/openwrt ] || git clone --depth 1 -b v$OPENWRT https://github.com/openwrt/openwrt.git $B/openwrt
	cd $B/openwrt
	if [ ! -d staging_dir/host ]; then
		tar xf $B/dl/$SDK --strip-components=1 --wildcards '*/staging_dir'
		mkdir -p $B/ib && tar xf $B/dl/$IB -C $B/ib --strip-components=1 --wildcards '*/staging_dir/host'
		cp -an $B/ib/staging_dir/host/bin/. staging_dir/host/bin/
	fi
	git checkout -q -- target/linux/ath79/tiny/config-default config/Config-build.in package/kernel/mac80211
	cat $TOP/kernel/kernel.config >> target/linux/ath79/tiny/config-default
	sed -i '/^\s*config IPV6$/,/^$/s/def_bool y/def_bool n/' config/Config-build.in
	rm -f package/kernel/mac80211/patches/subsys/130-disable_auto_vif.patch   # we want wlan0 without extra tools
	sed -i '/eval $(call Download,\(b43\|brcmsmac\))/d' package/kernel/mac80211/broadcom.mk   # Broadcom firmware is not needed
	cp $TOP/kernel/openwrt.config .config; make defconfig >/dev/null 2>&1; }
kernel(){ cd $B/openwrt; make -j$J target/linux/compile; make -j$J package/kernel/mac80211/compile package/firmware/wireless-regdb/compile; }
user(){
	S=https://sources.openwrt.org
	while read -r f h; do fetch "$B/src/$f" "$S/${f//\~/%7E}" $h; done <<< "$SOURCES"
	fetch $B/src/lua-$LUA.tar.gz https://www.lua.org/ftp/lua-$LUA.tar.gz $LUA_SHA
	fetch $B/src/doomgeneric-$DOOM.tar.gz https://github.com/ozkl/doomgeneric/archive/$DOOM.tar.gz $DOOM_SHA
	$TOP/userspace/build.sh; }
image(){ $TOP/mkimage.sh; }
testkernel(){ $TOP/tests/build-kernel.sh; }
for s in ${*:-toolchain kernel user image}; do echo "== $s"; ( $s ); done
