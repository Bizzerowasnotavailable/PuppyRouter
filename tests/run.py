#!/usr/bin/env python3
"""Run the tests on emulated routers.   usage: tests/run.py [-j JOBS] [SUITE...]

Every suite gets its own private network, made with user namespaces (no root needed):
  LAN computer 192.168.1.2  <-- lan0 -->  emulated PuppyRouter  <-- wan0 -->  "internet" 203.0.113.1
"""
import glob, hashlib, http.server, os, re, shutil, socket, struct, subprocess, sys, tempfile, threading, time, traceback, urllib.error, urllib.request

TESTS = os.path.dirname(os.path.abspath(__file__))
TOP = os.path.dirname(TESTS)
sys.path.insert(0, TESTS)
from console import VM

IMAGE = glob.glob(f"{TOP}/out/puppyrouter-{open(TOP + '/VERSION').read().strip()}-*-upgrade.bin")[0]
OLD = os.environ.get("OLD_IMAGE", IMAGE)	# what the upgrade test starts from
PW, R = "woofwoof1", "192.168.1.1"
bad = 0


def check(name, ok, info=""):
    global bad
    bad += not ok
    print(("PASS " if ok else "FAIL ") + name, "" if ok else repr(info)[:600], flush=True)


# ---- the "internet"
def internet():
    def dhcp():
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, b"wan0")
        s.bind(("", 67))
        while True:
            d, _ = s.recvfrom(2048)
            i, kind = 240, 0
            while d[i] != 255:
                if d[i] == 53:
                    kind = d[i + 2]
                i += 2 + d[i + 1]
            if kind not in (1, 3):
                continue
            me = socket.inet_aton("203.0.113.1")
            opts = b"\x35\x01" + bytes([2 if kind == 1 else 5]) + b"\x36\x04" + me + b"\x33\x04" + struct.pack(">I", 3600) + b"\x01\x04\xff\xff\xff\0\x03\x04" + me + b"\x06\x04" + me + b"\xff"
            s.sendto(b"\x02" + d[1:12] + b"\0" * 4 + socket.inet_aton("203.0.113.50") + me + b"\0" * 4 + d[28:44] + b"\0" * 192 + d[236:240] + opts, ("255.255.255.255", 68))

    def dns():
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind(("203.0.113.1", 53))
        while True:
            d, a = s.recvfrom(2048)
            q = d[12:d.index(b"\0", 12) + 5]
            s.sendto(d[:2] + b"\x81\x80\0\1\0\1\0\0\0\0" + q + b"\xc0\x0c\0\1\0\1\0\0\0\x3c\0\4" + socket.inet_aton("203.0.113.1"), a)

    def ntp():
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind(("203.0.113.1", 123))
        while True:
            d, a = s.recvfrom(2048)
            t = struct.pack(">II", int(time.time() + 86400 * 100 + 2208988800), 0)  # 100 days ahead, so that we can tell
            s.sendto(b"\x24\x01\x04\xec" + b"\0" * 8 + b"TEST" + t + d[40:48] + t + t, a)

    class Web(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a): pass
        def do_GET(self):
            b = self.client_address[0].encode() + b" " + b"x" * (3000000 if self.path == "/big" else 0)
            self.send_response(200); self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)

    for f in (dhcp, dns, ntp):
        threading.Thread(target=f, daemon=True).start()
    print("ready", flush=True)
    http.server.ThreadingHTTPServer(("203.0.113.1", 80), Web).serve_forever()


def probe(proto, ip, port):
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM if proto == "tcp" else socket.SOCK_DGRAM)
    s.settimeout(2.5)
    try:
        s.connect((ip, int(port)))
        if proto == "udp":
            s.send(b"\0" * 12); s.recv(100)
        print("open")
    except OSError as e:
        print("closed", e)


# ---- the lab
def sh(cmd, **kw):
    return subprocess.run(cmd, shell=True, capture_output=True, text=True, **kw)


class Lab:
    def __init__(self, name):
        self.flash = f"{TOP}/build/flash-{name}.bin"
        sh("mount -t tmpfs t /run; ip link set lo up; ip netns add wan; ip tuntap add dev lan0 mode tap; ip addr add 192.168.1.2/24 dev lan0; ip link set lan0 up; ip route add default via 192.168.1.1; ip -n wan link set lo up")
        self.net = None

    def boot(self, image=None, **env):
        sh("ip tuntap add dev wan0 mode tap")
        self.vm = VM(image, FLASH=self.flash, LAN="-nic tap,model=pcnet,ifname=lan0,script=no,downscript=no", WAN="-nic tap,model=pcnet,ifname=wan0,script=no,downscript=no,mac=52:54:00:00:00:99", **env)
        self.vm.expect("Linux version", 20)
        r = sh("ip link set wan0 netns wan && ip -n wan addr add 203.0.113.1/24 dev wan0 && ip -n wan link set wan0 up && ip -n wan route add 192.168.1.0/24 via 203.0.113.50")
        assert r.returncode == 0, r.stderr
        if self.net:
            self.net.kill()
        self.net = subprocess.Popen(["ip", "netns", "exec", "wan", sys.executable, __file__, "--internet"], stdout=subprocess.PIPE)
        self.net.stdout.readline()
        return self.up()

    def up(self, t=90):
        o = self.vm.expect("is up\n", t)
        for _ in range(60):
            try:
                urllib.request.urlopen(f"http://{R}/api/hello", timeout=2).read()
                return o
            except OSError:
                time.sleep(.5)
        raise TimeoutError("the desktop does not answer")

    def off(self):
        self.vm.stop()
        sh("ip -n wan link del wan0")

    def api(self, method, path, body=b""):
        q = urllib.request.Request(f"http://{R}/api/{path}", body if method != "GET" else None, {"X-Puppy": "1", "Cookie": getattr(self, "cookie", "")}, method=method)
        try:
            r = urllib.request.urlopen(q, timeout=90)
        except urllib.error.HTTPError as e:
            return e.code, e.read()
        if c := r.headers.get("Set-Cookie"):
            self.cookie = c.split(";")[0]
        return r.status, r.read()

    def ssh(self, cmd, pw=PW, extra=""):
        ask = tempfile.gettempdir() + f"/ask{os.getpid()}"
        open(ask, "w").write(f"#!/bin/sh\necho '{pw}'\n"); os.chmod(ask, 0o700)
        o = f"-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o NumberOfPasswordPrompts=1 -o ConnectTimeout=15 -F /dev/null {extra}"
        return sh(cmd.replace("SSH", f"ssh {o}").replace("SCP", f"scp -O {o}"), env={**os.environ, "SSH_ASKPASS": ask, "SSH_ASKPASS_REQUIRE": "force", "SSH_AUTH_SOCK": ""}, stdin=subprocess.DEVNULL, timeout=60)


def child(*a):
    global bad
    bad += subprocess.run([sys.executable, *a]).returncode != 0


# ---- suites
def suite_server(lab):
    lab.boot(IMAGE)
    child(TESTS + "/test_puppyd.py", R, "80", PW, "--fresh")
    lab.vm.login(PW)
    check("server never crashed", lab.vm.run("grep -c 'puppy web' /dev/null; ps | grep -c '[p]uppyd'; dmesg | grep -icE 'oom|killed'")[0].split() == ["0", "1", "0"])


def suite_desktop(lab):
    lab.boot(IMAGE)
    child(TESTS + "/test_desktop.py", f"http://{R}/", PW, TOP + "/build/shots", "--fresh")


def suite_doom(lab):
    """needs build/doom1.wad, the shareware data file"""
    lab.boot(IMAGE)
    child(TESTS + "/test_desktop.py", f"http://{R}/", PW, TOP + "/build/shots", "--fresh", "--doom", TOP + "/build/doom1.wad")
    v = lab.vm
    v.login(PW)
    o = v.run("pidof doom; ls /tmp/doom1.wad; ls -a /root/.doom; dmesg | grep -icE 'oom|unaligned|killed'")
    check("nothing is left running", "doom1.wad: No such" in o[0] and not o[0][0].isdigit() and o[0].endswith("0"), o)
    check("started in a terminal it explains itself", "from the desktop" in v.run("doom")[0])


def dnsq(name):
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.settimeout(5)
    s.sendto(b"\x12\x34\1\0\0\1\0\0\0\0\0\0" + b"".join(bytes([len(x)]) + x.encode() for x in name.split(".")) + b"\0\0\1\0\1", (R, 53))
    d = s.recv(600)
    return socket.inet_ntoa(d[-4:]) if d[7] else f"rcode {d[3] & 15}"


def suite_network(lab):
    lab.boot(IMAGE)
    r = lab.ssh(f"SSH root@{R} id", pw="")
    check("no SSH before a password is set", r.returncode == 255, r)
    lab.api("POST", "setup", PW.encode())
    time.sleep(3)
    r = lab.ssh(f"SSH root@{R} 'id -u; puppy info'")
    check("SSH with password", r.stdout.startswith("0\n"), r)
    check("SSH wrong password", lab.ssh(f"SSH root@{R} id", pw="wrong").returncode == 255)
    data = os.urandom(200000); f = tempfile.mktemp(); open(f, "wb").write(data)
    r = lab.ssh(f"SCP {f} root@{R}:up.bin && SCP root@{R}:up.bin {f}.back")
    check("scp both ways", r.returncode == 0 and open(f + ".back", "rb").read() == data, r)
    sh(f"ssh-keygen -q -t ed25519 -N '' -f {f}.key")
    lab.api("POST", "mkdir?p=/root/.ssh")
    lab.api("PUT", "put?p=/root/.ssh/authorized_keys", open(f + ".key.pub", "rb").read())
    r = lab.ssh(f"SSH root@{R} echo keyed", extra=f"-i {f}.key -o PasswordAuthentication=no")
    check("SSH with key", r.stdout == "keyed\n", r)
    check("WAN address by DHCP", "wan 203.0.113.50 203.0.113.1 203.0.113.1" in lab.ssh(f"SSH root@{R} puppy info").stdout)
    check("DNS puppy.lan", dnsq("puppy.lan") == R, dnsq("puppy.lan"))
    check("DNS forwarding", dnsq("www.example.com") == "203.0.113.1", dnsq("www.example.com"))
    b = urllib.request.urlopen("http://203.0.113.1/", timeout=10).read()
    check("NAT: LAN reaches the internet, seen as the router", b.startswith(b"203.0.113.50 "), b)
    check("NAT: 3 MB download", len(urllib.request.urlopen("http://203.0.113.1/big", timeout=60).read()) > 3000000)
    w = lambda *a: subprocess.run(["ip", "netns", "exec", "wan", sys.executable, __file__, "--probe", *a], capture_output=True, text=True).stdout
    for a in (("tcp", "203.0.113.50", "80"), ("tcp", "203.0.113.50", "22"), ("udp", "203.0.113.50", "53"), ("tcp", R, "80"), ("tcp", R, "22")):
        check(f"firewall: {a} closed from WAN", w(*a).startswith("closed"))
    s = socket.create_server(("192.168.1.2", 9999))
    threading.Thread(target=lambda: s.accept()[0].close(), daemon=True).start()
    check("firewall: LAN computer closed from WAN", w("tcp", "192.168.1.2", "9999").startswith("closed"))
    check("the same port is open from the LAN side", lab.ssh(f"SSH root@{R} 'nc 192.168.1.2 9999 </dev/null; echo $?'").stdout == "0\n")
    s.close()
    check("ping from WAN", sh("ip netns exec wan ping -c1 -W3 203.0.113.50").returncode == 0)
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1); s.setsockopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, b"lan0"); s.bind(("", 68)); s.settimeout(8)
    s.sendto(b"\1\1\6\0abcd\0\0\x80\0" + b"\0" * 16 + b"\2\0\0\0\0\7" + b"\0" * 202 + b"\x63\x82\x53\x63\x35\1\1\xff", ("255.255.255.255", 67))
    d = s.recv(2000)
    check("LAN DHCP offer", socket.inet_ntoa(d[16:20]).startswith("192.168.1.") and b"\x03\x04" + socket.inet_aton(R) in d and b"\x06\x04" + socket.inet_aton(R) in d, d)
    s.close()
    lab.vm.login(PW)
    for _ in range(30):
        t = int(lab.vm.run("date +%s")[0])
        if t > time.time() + 99 * 86400:
            break
        time.sleep(1)
    check("clock set from the internet", abs(t - time.time() - 8640000) < 60, t)
    # settings
    v = lab.vm
    v.run("sed -i \"s/^LAN_IP=.*/LAN_IP='192.168.77.1'/;s/^WAN=.*/WAN='off'/\" /etc/puppy.conf; puppy net", 40)
    sh("ip addr add 192.168.77.2/24 dev lan0")
    check("new LAN address", b"auth" in urllib.request.urlopen("http://192.168.77.1/api/hello", timeout=15).read())
    check("WAN off", "wan none" in v.run("puppy netinfo")[0], v.run("puppy netinfo"))
    v.run("sed -i \"s/^LAN_IP=.*/LAN_IP='192.168.1.1'/;s/^WAN=.*/WAN='on'/\" /etc/puppy.conf; mv /usr/sbin/xtables /tmp/x; puppy net", 40)
    time.sleep(4)
    check("broken firewall keeps WAN off", "wan none" in v.run("puppy netinfo")[0] and w("tcp", "203.0.113.50", "80").startswith("closed"))


def suite_storage(lab):
    lab.boot(IMAGE)
    v = lab.vm
    lab.api("POST", "setup", PW.encode()); v.login(PW)
    check("storage is flash", v.run("cat /tmp/run/storage")[0] == "flash")
    time.sleep(3); lab.ssh(f"SSH root@{R} true")
    v.run("echo persistent > /root/note; printf '#!/bin/sh\\necho ran > /tmp/rc-ran\\n' > /etc/rc.local; chmod +x /etc/rc.local")
    lab.api("POST", "login", PW.encode())
    c, backup = lab.api("GET", "backup")
    check("backup", c == 200 and backup[:2] == b"\x1f\x8b", (c, backup[:50]))
    v.send("reboot\n"); lab.up(); v.login(PW)
    o = v.run("cat /root/note /tmp/rc-ran; ls /etc/dropbear")[0]
    check("files, password, startup script and SSH key survive a reboot", o.startswith("persistent\nran\n") and "ed25519" in o, o)
    # pull the plug in the middle of writing, three times
    seen = []
    for i in range(3):
        v.send("while :; do head -c 40000 /dev/urandom > /root/junk; cp /root/junk /root/junk2; done\n"); time.sleep(2 + i * .7)
        lab.off(); lab.boot(); v = lab.vm; v.login(PW)
        seen.append(v.run("cat /root/note /tmp/run/storage")[0])
    check("survives losing power while writing", seen == ["persistent\nflash"] * 3, seen)
    o = v.run("rm /root/junk*; dd if=/dev/urandom of=/root/big bs=4096 2>&1; ls /root; rm /root/big; echo fine > /root/after; cat /root/after", 120)[0]
    check("full storage is an error, not a disaster", "No space" in o and o.endswith("fine"), o[-300:])
    lab.api("POST", "login", PW.encode())
    v.run("rm /root/note; echo changed > /root/after")
    c, o = lab.api("PUT", "put?p=/tmp/restore.tar.gz", backup)
    c, o = lab.api("POST", "run?a=restore")
    check("restore a backup", b"Restored" in o and v.run("cat /root/note")[0] == "persistent", o)
    lab.api("PUT", "put?p=/tmp/restore.tar.gz", b"garbage"); c, o = lab.api("POST", "run?a=restore")
    check("bad backup refused", b"not a valid backup" in o, o)
    # reset button while running, through a stand-in for the GPIO file
    v.run("echo 1 > /tmp/btn; echo /tmp/btn > /tmp/run/button; killall puppyd"); time.sleep(3)
    v.send("echo 0 > /tmp/btn; sleep 4; echo 1 > /tmp/btn\n"); time.sleep(6)
    check("a 4 second press does nothing", v.run("cat /root/note")[0] == "persistent")
    v.send("echo 0 > /tmp/btn\n")
    lab.up()
    check("holding reset for 10 seconds erases everything", b'"setup":true' in lab.api("GET", "hello")[1], lab.api("GET", "hello"))
    lab.api("POST", "setup", PW.encode()); v.login(PW)
    o = v.run("ls -a /root; cat /tmp/run/storage")[0]
    check("files are gone after the reset", "note" not in o and o.endswith("flash"), o)
    v.run("echo again > /root/note; sync"); lab.off()
    # a simulated GPIO chip reads 0 on every line, like a reset button that is held down during start
    o = lab.boot(APPEND="gpio_mockup.gpio_mockup_ranges=-1,23")
    check("holding reset during start erases everything", "erasing storage" in o and b'"setup":true' in lab.api("GET", "hello")[1], o[-1500:])


def suite_install(lab):
    """what "mtd write factory.bin linux" leaves behind on a router that ran DD-WRT"""
    fw = open(IMAGE.replace("upgrade", "factory"), "rb").read()
    before = os.urandom(0x20000) + fw + os.urandom(0x400000 - 0x20000 - len(fw))
    open(lab.flash, "wb").write(before)
    o = lab.boot()
    v = lab.vm
    check("boots over old data", v.log is not None and "damaged" not in o, o[-1000:])
    lab.api("POST", "setup", PW.encode()); v.login(PW)
    check("storage is flash", v.run("cat /tmp/run/storage")[0] == "flash")
    c = tempfile.mktemp()
    r = sh(f"{TOP}/sdk/puppycc {TOP}/rootfs/usr/share/examples/hello.c -o {c}")
    lab.api("PUT", "put?p=/root/bin/hello", open(c, "rb").read()); lab.api("POST", "chmod?p=/root/bin/hello&m=755")
    check("a C program from the SDK runs", "Hello from a mips running Linux 6.12" in v.run("hello")[0], (r, v.run("hello")))
    check("the example script runs", v.run("sh /usr/share/examples/hello.sh </dev/null")[1] == 0)
    v.run("stty sane; stty cols 900; echo mine > /root/note; echo 'exit 1 (((' >> /etc/puppy.conf; sync")
    v.send("reboot\n"); lab.up(); v.login(PW)
    check("a broken settings file does not stop the system", v.run("cat /root/note")[0] == "mine")
    v.run("echo 'reboot' > /etc/rc.local; chmod +x /etc/rc.local; sync"); lab.off()
    lab.boot(APPEND="puppy.safe"); v = lab.vm
    lab.api("POST", "setup", PW.encode()); v.login(PW)
    check("safe mode escapes a reboot loop", v.run("cat /tmp/run/storage; ls /root")[0].split("\n") == ["safe", "bin"], v.run("cat /tmp/run/storage; ls /root"))
    o = v.run("puppy rescue; cat /tmp/flash/upper/root/note; rm /tmp/flash/upper/etc/rc.local")
    check("safe mode can still reach and repair the files", o[0].endswith("mine") and o[1] == 0, o)
    v.run("puppy reboot"); lab.off(); lab.boot(); v = lab.vm; v.login(PW)
    check("repaired", v.run("cat /root/note /tmp/run/storage")[0] == "mine\nflash")
    lab.off(); lab.boot(APPEND="puppy.safe"); v = lab.vm; lab.api("POST", "setup", PW.encode()); v.login(PW)
    v.run("puppy reset"); lab.off(); lab.boot(); v = lab.vm
    check("reset works from safe mode", b'"setup":true' in lab.api("GET", "hello")[1])
    lab.off()
    d = bytearray(open(lab.flash, "rb").read())
    check("bootloader and calibration were never touched", d[0x400:0x20000] == before[0x400:0x20000] and d[0x3f0000:] == before[0x3f0000:])
    begin = 0x20000 + os.path.getsize(IMAGE) // 65536 * 65536  # the storage follows the system
    d[begin:0x3f0000] = os.urandom(0x3f0000 - begin)
    open(lab.flash, "wb").write(d)
    lab.boot(); v = lab.vm
    lab.api("POST", "setup", PW.encode()); v.login(PW)
    check("repairs ruined storage", v.run("cat /tmp/run/storage; echo ok > /root/t; cat /root/t")[0] == "flash\nok", v.run("cat /tmp/run/storage; dmesg | tail -5"))


def suite_upgrade(lab):
    lab.boot(OLD)
    v = lab.vm
    lab.api("POST", "setup", PW.encode()); v.login(PW)
    fw = open(IMAGE, "rb").read()
    up = lambda d: (lab.api("PUT", "put?p=/tmp/firmware.bin", d)[0], lab.api("POST", "run?a=checkfw")[1])
    def resum(d):
        return d[:76] + hashlib.md5(d[:76] + bytes.fromhex("dcd73aa5c39598fbddf9e7f40eae4738") + d[92:]).digest() + d[92:]
    check("good firmware accepted", up(fw)[1].startswith(b"ok"), up(fw))
    d = bytearray(fw); d[2000000] ^= 1
    check("one flipped bit refused", b"damaged" in up(bytes(d))[1])
    check("other hardware refused", b"different router" in up(resum(fw[:64] + b"\x08\x41\x00\x09" + fw[68:]))[1])
    check("image with bootloader refused", b"bootloader" in up(resum(fw[:148] + b"\0\0\0\1" + fw[152:]))[1])
    check("random file refused", b"error" in up(os.urandom(5000))[1])
    check("too big refused", b"too big" in up(resum(fw + b"\xff" * 1200000))[1])
    c, o = lab.api("POST", "run?a=upgrade")
    check("upgrade refuses a bad file by itself", b"error" in o, o)
    lab.api("POST", "rm?p=/tmp/firmware.bin")
    time.sleep(3); lab.ssh(f"SSH root@{R} true")
    v.run("echo keepme > /root/note; ls -l /root; sed -i \"s/^HOSTNAME=.*/HOSTNAME='rex'/\" /etc/puppy.conf; mkdir -p /root/bin; echo 'echo hi' > /root/bin/x; dd if=/dev/zero bs=1 count=4 of=/tmp/z; sync")
    key = v.run("md5sum < /etc/dropbear/dropbear_ed25519_host_key")[0]
    new = resum(fw[:-100] + bytes(100)) if fw[-100:] == b"\xff" * 100 else fw
    check("upload", up(new)[1].startswith(b"ok"))
    c, o = lab.api("POST", "run?a=upgrade")
    check("upgrade starts", b"Writing the firmware" in o, o)
    o = v.expect("Linux version", 200)
    check("flash was written and verified", "write failed" not in o and "100%" in o, o[-800:])
    o = lab.up()
    check("the new version runs", f"PuppyRouter {open(TOP + '/VERSION').read().strip()} is up" in o, o[-300:])
    check("settings were carried over", "restoring settings" in o, o[-800:])
    v.login(PW)
    o = v.run("cat /root/note; hostname; md5sum < /etc/dropbear/dropbear_ed25519_host_key; cat /root/bin/x; cat /tmp/run/storage")[0].split("\n")
    check("files, name and SSH key kept", o == ["keepme", "rex", key, "echo hi", "flash"], (o, key))
    disk = open(lab.flash, "rb").read()
    n = len(new) // 65536 * 65536  # the last bytes only mark where storage begins
    check("firmware is in flash", disk[131072:131072 + n] == new[:n])
    check("bootloader and calibration untouched", disk[4128768:] == b"\xff" * 65536 and disk[65536:131072] == b"\xff" * 65536)
    lab.api("POST", "login", PW.encode()); up(fw)
    v.run("puppy upgrade clean")
    v.expect("Linux version", 200); lab.up()
    check("clean install forgets everything", b'"setup":true' in lab.api("GET", "hello")[1])


def suite_wifi(lab):
    lab.boot(TOP + "/build/wifitest.bin")
    v = lab.vm
    lab.api("POST", "setup", PW.encode()); v.login(PW)
    check("Wi-Fi is off by default", "wifi off" in v.run("puppy netinfo")[0])
    v.run("sed -i \"s/^WIFI=.*/WIFI='on'/;s/^WIFI_SSID=.*/WIFI_SSID='Puppy Net'/;s/^WIFI_KEY=.*/WIFI_KEY='bark bark 42'/\" /etc/puppy.conf; puppy wifi", 40)
    time.sleep(3)
    check("access point is on", "wifi on" in v.run("puppy netinfo")[0], v.run("cat /tmp/log/hostapd; dmesg | tail -20; ifconfig -a; ls /lib/modules"))
    conf = "ap_scan=1\\nnetwork={\\nssid=\"Puppy Net\"\\npsk=\"%s\"\\nkey_mgmt=WPA-PSK\\nproto=RSN\\npairwise=CCMP\\n}\\n"
    v.run("printf '" + conf % "wrong password" + "' > /tmp/w.conf; ifconfig wlan1 up; wpa_supplicant -B -P /tmp/w.pid -D nl80211 -i wlan1 -c /tmp/w.conf")
    time.sleep(12)
    check("wrong Wi-Fi password refused", v.run("cat /sys/class/net/wlan1/operstate")[0] != "up")
    v.run("kill $(cat /tmp/w.pid); sleep 1; printf '" + conf % "bark bark 42" + "' > /tmp/w.conf; wpa_supplicant -B -P /tmp/w.pid -D nl80211 -i wlan1 -c /tmp/w.conf")
    for _ in range(20):
        time.sleep(1)
        if v.run("cat /sys/class/net/wlan1/operstate")[0] == "up":
            break
    check("WPA2 client connects", v.run("cat /sys/class/net/wlan1/operstate")[0] == "up", v.run("dmesg | tail"))
    o = v.run("printf '#!/bin/sh\\necho $1 $ip $router\\n' > /tmp/lease; chmod +x /tmp/lease; udhcpc -n -q -i wlan1 -s /tmp/lease", 40)[0]
    check("client gets an address over the air", re.search(r"bound 192\.168\.1\.\d+ 192\.168\.1\.1", o), o)
    v.run("sed -i \"s/^WIFI=.*/WIFI='off'/\" /etc/puppy.conf; puppy wifi"); time.sleep(2)
    check("Wi-Fi turns off again", "wifi off" in v.run("puppy netinfo")[0])


SUITES = [k[6:] for k in globals() if k.startswith("suite_")]
if __name__ == "__main__":
    a = sys.argv[1:]
    if a[:1] == ["--internet"]:
        internet()
    elif a[:1] == ["--probe"]:
        probe(*a[1:])
    elif a[:1] == ["--inside"]:
        lab = Lab(a[1])
        try:
            globals()["suite_" + a[1]](lab)
        except Exception:
            bad += 1
            traceback.print_exc()
            print("FAIL stopped early; console said:", getattr(getattr(lab, "vm", None), "log", "")[-1500:])
        finally:
            if hasattr(lab, "vm"): lab.vm.stop()
            if lab.net: lab.net.kill()
        print(f"{a[1]}: {bad} failed")
        sys.exit(bad > 0)
    else:
        names = a or SUITES
        ps = [(n, subprocess.Popen(["unshare", "-rnm", "--kill-child", sys.executable, __file__, "--inside", n], stdout=open(f"{TOP}/build/test-{n}.log", "w"), stderr=subprocess.STDOUT)) for n in names]
        rc = 0
        for n, p in ps:
            f = p.wait() != 0
            rc |= f
            t = open(f"{TOP}/build/test-{n}.log").read()
            print(f"{n}: {'FAILED' if f else 'ok'}, {t.count(chr(10) + 'PASS ') + t.startswith('PASS ')} checks passed" + (f", see build/test-{n}.log" if f else ""))
        sys.exit(rc)
