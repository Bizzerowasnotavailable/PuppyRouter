#!/bin/bash
# Boot a PuppyRouter image in QEMU with a 4 MB flash chip laid out like the router's.
# usage: tests/vm.sh new IMAGE | tests/vm.sh run      (desktop: http://127.0.0.1:8080, ssh: port 2222)
set -eu
TOP=$(cd "$(dirname "$0")/.." && pwd); B=$TOP/build; F=${FLASH:-$B/vm-flash.bin}
QEMU=${QEMU:-$B/tools/root/usr/bin/qemu-system-mips}
if [ "$1" = new ]; then
	python3 - "$2" "$F" <<'PY'
import sys
fw = open(sys.argv[1], "rb").read()
assert len(fw) <= 3904 * 1024
open(sys.argv[2], "wb").write((b"\xff" * 131072 + fw).ljust(4032 * 1024, b"\xff") + b"\xff" * 65536)
PY
fi
exec env LD_LIBRARY_PATH=$B/tools/root/usr/lib $QEMU -L $B/tools/root/usr/share/qemu -M malta -cpu 24Kc -m 32 \
	-kernel $(echo $B/ow-malta/build_dir/target-*/linux-malta_be/linux-6.*/vmlinux) \
	-append "console=ttyS0,115200 mtdparts=1e000000.flash:128k(u-boot)ro,3904k(firmware),64k(art)ro rootfstype=squashfs panic=3 ${APPEND:-}" \
	-drive file=$F,format=raw,if=pflash \
	${LAN:--nic user,model=pcnet,net=192.168.1.0/24,host=192.168.1.2,hostfwd=tcp:127.0.0.1:8080-192.168.1.1:80,hostfwd=tcp:127.0.0.1:2222-192.168.1.1:22} \
	${WAN:--nic user,model=pcnet} -vga none -display none -serial ${SERIAL:-stdio} -monitor none ${QEMU_ARGS:-}
