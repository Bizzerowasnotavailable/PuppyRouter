# PuppyRouter

A very small Unix computer that happens to be a router.

PuppyRouter is firmware for the **TP-Link TL-WR841N/ND v8** (4 MB flash, 32 MB RAM). It turns the router into a tiny computer you use from a web browser, with a Window Maker style desktop, a real terminal, and room for your own programs.

![The PuppyRouter desktop](docs/desktop.png)

## What is inside

- **Desktop:** windows, dock, clip with four workspaces, miniwindows and a right-click menu
- **Apps:** terminal, file manager, text editor, system monitor, settings, front light control
- **Unix:** Linux 6.12, BusyBox (`sh`, `vi`, `awk`, `tar`, ...), Lua 5.4, SSH server and client
- **Doom:** the real engine, running on the router and played in the browser, with sound effects
- **Router:** NAT and firewall, DHCP, DNS (`http://puppy.lan`), 2.4 GHz Wi-Fi with WPA2, internet time
- **Storage:** about 900 KB of flash for your files, which survives restarts

What was left out to make it fit: IPv6, PPPoE, HTTPS, WPA3, and a package manager.

## Doom

![Doom in a window on the desktop](docs/doom.png)

Open **Programs > Doom** and choose `doom1.wad`, the data file of the [free shareware version](https://doomwiki.org/wiki/DOOM1.WAD). It is not included here. At 4 MB it is bigger than the router's whole free storage, so your browser remembers it and lends it to the router's memory while you play.

The game itself runs on the router, and the browser is only its screen, speaker and keyboard. Saved games are stored on the router. There is no music, and the full versions of Doom need more memory than the router has.

## Before you flash

> **Only the TL-WR841N/ND version 8 works.** The version is on the label underneath, for example "Ver:8.4". Flashing any other model or version will break it.

**This is early, lightly tested firmware.** It has been installed on one real router, from DD-WRT, where it starts and serves the desktop. Most other tests were done in an emulator, which cannot check everything. See [Status](#status), and only flash a router you can afford to lose.

1. **Save a copy of the whole flash.** It holds the radio calibration, which is unique to your unit. From DD-WRT:
   ```sh
   ssh root@192.168.1.1 'cat /dev/mtdblock/6' > router-backup.bin   # "fullflash" in /proc/mtd
   ls -l router-backup.bin                                          # must be 4194304 bytes
   ```
   Keep the file somewhere safe and private, since it also contains your passwords.
2. **Get the rescue file ready.** Read [If it does not start](#if-it-does-not-start) first, not afterwards.
3. Use a network cable, not Wi-Fi.

## Install

### From DD-WRT

```sh
cd out
sha256sum -c SHA256SUMS
ssh root@192.168.1.1 'cat > /tmp/fw.bin' < puppyrouter-0.2-wr841nd-v8-factory.bin
ssh root@192.168.1.1 'md5sum /tmp/fw.bin; grep linux /proc/mtd'
md5sum puppyrouter-0.2-wr841nd-v8-factory.bin
```

Go on only if both checksums match and the `linux` partition is `003c0000`. Then:

```sh
ssh root@192.168.1.1 'mtd -r write /tmp/fw.bin linux'
```

Leave it alone for 3 minutes. It restarts by itself.

### From the original TP-Link firmware or OpenWrt

- TP-Link: use **System Tools > Firmware Upgrade** with the `factory.bin` file.
- OpenWrt: `sysupgrade -n -F puppyrouter-0.2-wr841nd-v8-upgrade.bin`

These two routes use the same image format as OpenWrt's own files, but have not been tried.

### Later versions, and going back

**Settings > Firmware** checks and installs new PuppyRouter versions and keeps your settings and files. It also accepts other firmware for this router in TP-Link format, such as OpenWrt or the original (without "boot" in its name). To return to DD-WRT, cut the firmware out of your backup and flash it with the TFTP rescue below. DD-WRT then starts with default settings.

```sh
dd if=router-backup.bin of=wr841nv8_tp_recovery.bin bs=64k skip=2 count=60
```

Never flash the whole `router-backup.bin` that way: it also contains the bootloader, and everything would end up in the wrong place.

## First start

1. Connect your computer to a LAN port and open **http://192.168.1.1**.
2. Choose a password. It is used for the desktop, for SSH and for the serial console, with the user name `root`.
3. Wi-Fi is off until you turn it on in **Settings > Wi-Fi**.

If the WAN side of your network also uses 192.168.1.x, Settings tells you, and you need to change the router address there.

## If it does not start

There are three levels of rescue, from mild to drastic.

| Problem | What to do |
|---|---|
| A program or setting of yours broke it | Plug it in, wait until the power light **blinks quickly**, then tap **Reset**. It starts in safe mode with default settings. Choose a temporary password, open a terminal and run `puppy rescue` to repair your files. |
| Forgot the password, or want a clean start | Same, but hold **Reset** for 5 seconds. Everything you changed is erased. While it is running, holding Reset for 10 seconds does the same. |
| It does not start at all | Use the bootloader's TFTP rescue, below. |

**TFTP rescue.** The bootloader can load firmware over the network even when the system is broken:

1. Rename a firmware file to `wr841nv8_tp_recovery.bin`. The `factory.bin` from here works, or an original TP-Link v8 image *without* "boot" in its name.
2. Give your computer the address `192.168.0.66`, netmask `255.255.255.0`, and connect it to a **LAN** port.
3. Serve the folder with that file over TFTP, for example `sudo dnsmasq -d -p0 --enable-tftp --tftp-root="$PWD"`.
4. Hold **Reset** while plugging in the router, and keep holding for about 10 seconds. The file is fetched and flashed. Wait 3 minutes.

## Make your own programs

Any executable in `/root/bin` shows up in the Programs window. A comment on the second line gives it a name:

```sh
#!/bin/sh
#: Hello - a short description
echo "Woof!"
```

- **Shell and Lua** need nothing else: write them in the Editor and press **Run**. For full-screen terminal programs in Lua, see `/usr/lib/lua/tty.lua`.
- **C** is compiled on your PC with `sdk/puppycc hello.c -o hello`, after `./build.sh toolchain`. Upload the result with the Files app and choose *Make runnable*.
- Programs run at startup from `/etc/rc.local`, if that file exists and is executable.

Other handy commands: `puppy help`, `puppy info`, and from your PC `scp -O file root@192.168.1.1:`.

## Build it

On x86_64 Linux with the usual build tools (listed at the top of `build.sh`):

```sh
./build.sh
```

Images appear in `out/`. The build downloads OpenWrt's ready-made compiler, so it takes about half an hour rather than several. Every download is pinned by checksum in `versions`.

| Path | What it is |
|---|---|
| `kernel/` | The kernel diet, on top of OpenWrt's configuration |
| `userspace/` | How BusyBox, Lua, Dropbear, hostapd and iptables are built |
| `src/puppyd.c` | The desktop server: HTTP, WebSocket terminals, files, DNS |
| `src/doom/` | Screen, sound, input and file access for Doom |
| `rootfs/` | Everything else on the system, including the desktop in `rootfs/www` |
| `mkimage.sh` | Puts it all together into flashable images |
| `tests/` | The emulator and the automatic tests |

### Try it without a router

```sh
./build.sh testkernel
tests/vm.sh new out/puppyrouter-0.2-wr841nd-v8-upgrade.bin   # then open http://127.0.0.1:8080
QEMU=$(command -v qemu-system-mips) tests/run.py             # all tests, about 2 minutes
```

This needs `qemu-system-mips`, and Firefox or LibreWolf for the desktop tests. The Wi-Fi tests also need `userspace/build.sh wpa_supplicant` and `./mkimage.sh wifitest`, and the Doom test needs `build/doom1.wad`.

## Security notes

- Everything runs as root, like on the classic home computers it imitates. Only give the password to people you trust with the whole machine.
- The desktop uses plain HTTP, because TLS does not fit. Use it on your own network only. For anything sensitive, use SSH.
- The desktop, SSH and DNS answer on the LAN side only, and the firewall blocks incoming connections from the WAN.

## Status

Version 0.1 was installed from DD-WRT on one real router: it starts, and the desktop page and DNS work over a LAN port. Version 0.2, which adds Doom, has not been on a real router yet. Everything else was tested in QEMU, with the same programs, the same flash layout and a kernel with the same settings.

| Tested in the emulator | Not yet confirmed on a real router |
|---|---|
| Install over old DD-WRT data, upgrade, reset, safe mode | Saving files across a restart |
| Losing power while writing, full or ruined storage | The WAN port, and all four LAN ports |
| NAT, firewall, DHCP, DNS, clock, SSH | The radio (the access point works with simulated radios) |
| Every desktop app and Doom, by mouse and keyboard | Front lights and the reset button (a simulated button works) |

The hardware parts use OpenWrt 25.12's drivers and its board description for this exact router. The image header, memory addresses and compression match OpenWrt's official image for it.

### Sources for the install and rescue steps

- [Writing firmware from DD-WRT with `mtd`](https://forum.openwrt.org/t/tl-wr810n-from-dd-wrt-to-openwrt/38715), on a related model
- [TFTP rescue names and addresses](https://forum.archive.openwrt.org/viewtopic.php?id=55663)

## License

The code in this repository is MIT licensed, except `src/doom/`, which is GPL-2.0 like the [doomgeneric](https://github.com/ozkl/doomgeneric) engine it is built with. Doom is a trademark of id Software, and its game data is not part of this project. The firmware images also contain Linux, BusyBox, iptables and other programs under their own licenses, mostly GPL-2.0. `versions` and the build scripts say exactly which sources they are built from.
