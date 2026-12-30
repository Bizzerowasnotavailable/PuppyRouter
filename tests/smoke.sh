#!/bin/bash
# Run each program once under user-mode emulation, so that a broken build never reaches a router.
TOP=$(cd "$(dirname "$0")/.." && pwd); R=$TOP/build/rootfs; Q=${QEMU_USER:-$TOP/build/tools/root/usr/bin/qemu-mips-static}; rc=0
t(){ o=$($Q -cpu 24Kc -L $R $R/$2 "${@:3}" 2>&1 </dev/null | head -3); if grep -q -- "$1" <<< "$o"; then echo "PASS $2"; else echo "FAIL $2: $o"; rc=1; fi; }
t PuppyRouter bin/busybox uname -o
t "^7$" usr/bin/lua -e "print(7.0 // 1 | 0)"
t "hostapd v2" usr/sbin/hostapd -v
t "iptables v1.8" usr/sbin/xtables iptables -V
t "Dropbear" usr/sbin/dropbear -V
t "usage: puppyd" usr/sbin/puppyd -h
t "Doom needs a screen" usr/bin/doom
t "swconfig" usr/sbin/swconfig
exit $rc
