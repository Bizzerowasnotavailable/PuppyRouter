#!/bin/bash
# Build the emulator's kernel: same version and trimming as the router's, for QEMU's Malta board.
set -euo pipefail
TOP=$(cd "$(dirname "$0")/.." && pwd); B=$TOP/build; M=$B/ow-malta
[ -d $B/openwrt/staging_dir/host ] || { echo "Run ./build.sh toolchain first."; exit 1; }
if [ ! -d $M ]; then
	mkdir -p $M/staging_dir
	tar -C $B/openwrt --exclude=./build_dir --exclude=./staging_dir --exclude=./tmp --exclude=./.git --exclude=./bin --exclude=./logs -cf - . | tar -C $M -xf -
	cp -a $B/openwrt/staging_dir/toolchain-* $M/staging_dir/
	ln -s ../../openwrt/staging_dir/host $M/staging_dir/host
	cat $TOP/kernel/kernel.config $TOP/tests/malta-kernel.config >> $M/target/linux/malta/be/config-default
fi
cd $M
{ echo CONFIG_TARGET_malta=y; echo CONFIG_TARGET_malta_be=y; echo CONFIG_PACKAGE_kmod-mac80211-hwsim=y; grep KERNEL_ $TOP/kernel/openwrt.config; } > .config
make defconfig >/dev/null 2>&1
make -j${JOBS:-$(nproc)} target/linux/compile
