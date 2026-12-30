#!/usr/bin/env python3
"""End-to-end tests for the desktop server. Meant for the emulator (tests/vm.sh).

usage: test_puppyd.py HOST PORT PASSWORD [--fresh]

Some checks ask the server to do terrible things to prove that it refuses, so
the script stops right away unless the target says it is PuppyRouter under QEMU.
"""
import base64, json, os, socket, struct, sys, threading, time
from urllib.parse import quote as q

HOST, PORT, PW = sys.argv[1], int(sys.argv[2]), sys.argv[3]
FRESH, WORK = "--fresh" in sys.argv, "/tmp/puppytest"
bad = 0


def check(name, ok, info=""):
    global bad
    bad += not ok
    print(("PASS " if ok else "FAIL ") + name, "" if ok else info, flush=True)


def conn():
    return socket.create_connection((HOST, PORT), 30)


def req(method, path, body=b"", cookie=None, puppy=True, extra=""):
    s = conn()
    head = f"{method} {path} HTTP/1.1\r\nHost: {HOST}:{PORT}\r\nContent-Length: {len(body)}\r\n{extra}"
    if cookie is not None:
        head += f"Cookie: x=1; puppy={cookie}\r\n"
    if puppy:
        head += "X-Puppy: 1\r\n"
    d = b""
    try:
        s.sendall(head.encode() + b"\r\n" + body)
        while r := s.recv(65536):
            d += r
    except (BrokenPipeError, ConnectionResetError):
        pass
    s.close()
    h, _, b = d.partition(b"\r\n\r\n")
    return (int(h.split()[1]) if h else 0), h.decode("latin1"), b


def ws(cookie, query="", origin=None):
    s, key = conn(), base64.b64encode(os.urandom(16)).decode()
    s.sendall((f"GET /ws?c=90&r=30{query} HTTP/1.1\r\nHost: {HOST}:{PORT}\r\nOrigin: {origin or f'http://{HOST}:{PORT}'}\r\n"
               f"Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nCookie: puppy={cookie}\r\n\r\n").encode())
    b = b""
    while b"\r\n\r\n" not in b and (r := s.recv(4096)):
        b += r
    h, _, rest = b.partition(b"\r\n\r\n")
    return s, h.decode("latin1"), bytearray(rest)


def frame(d, op=2):
    m, n = os.urandom(4), len(d)
    size = bytes([0x80 | n]) if n < 126 else b"\xfe" + struct.pack(">H", n)
    return bytes([0x80 | op]) + size + m + bytes(c ^ m[i & 3] for i, c in enumerate(d))


def read_until(s, buf, pat, t=20):
    """returns (terminal output, closed?)"""
    out, end = b"", time.time() + t
    s.settimeout(1)
    while time.time() < end:
        while len(buf) >= 2:
            n, k = buf[1] & 127, 2
            if n == 126:
                if len(buf) < 4:
                    break
                n, k = struct.unpack(">H", buf[2:4])[0], 4
            if len(buf) < k + n:
                break
            op = buf[0] & 15
            if op == 2:
                out += buf[k:k + n]
            del buf[:k + n]
            if op == 8:
                return out, True
        if pat and pat in out:
            return out, False
        try:
            r = s.recv(65536)
            if not r:
                return out, True
            buf += r
        except socket.timeout:
            pass
    return out, False


c, _, b = req("GET", "/api/hello")
hello = json.loads(b)
check("hello", c == 200 and hello["auth"] is False, b)
if FRESH:
    check("fresh system asks for setup", hello["setup"] is True, b)
    check("login refused before setup", req("POST", "/api/login", b"")[0] == 403)
    check("short password refused", req("POST", "/api/setup", b"abc")[0] == 400)
    check("setup needs X-Puppy", req("POST", "/api/setup", PW.encode(), puppy=False)[0] == 403)
    check("setup", req("POST", "/api/setup", PW.encode())[0] == 200)
check("setup closed afterwards", req("POST", "/api/setup", b"hijacked1")[0] == 403)
check("wrong password", req("POST", "/api/login", b"nope-nope")[0] == 403)
c, h, _ = req("POST", "/api/login", PW.encode())
tok = h.split("puppy=")[1].split(";")[0] if "puppy=" in h else ""
check("login", c == 200 and len(tok) == 32 and "HttpOnly" in h and "SameSite=Strict" in h, h)

# --- refuse to go on anywhere but in the emulator
ver = json.loads(req("GET", "/api/stat", cookie=tok)[2])["ver"]
cpu = req("GET", "/api/get?p=/proc/cpuinfo", cookie=tok)[2]
if not ver.startswith("PuppyRouter") or b"MIPS Malta" not in cpu:
    sys.exit("This is not PuppyRouter in the emulator. Stopping before the destructive checks.")
req("POST", f"/api/rm?p={WORK}", cookie=tok)
check("mkdir", req("POST", f"/api/mkdir?p={WORK}", cookie=tok)[0] == 200)

for p in ("stat", "ps", "ls?p=/", "conf", "get?p=/etc/passwd", "backup", "leds", "apps"):
    check(f"no session, no {p}", req("GET", "/api/" + p)[0] == 401)
check("no session, no upload", req("PUT", f"/api/put?p={WORK}/evil", b"x")[0] == 401)
check("forged cookie", req("GET", "/api/stat", cookie="0" * 32)[0] == 401)
check("empty cookie", req("GET", "/api/stat", cookie="")[0] == 401)
check("CSRF guard", req("POST", f"/api/mkdir?p={WORK}/csrf", cookie=tok, puppy=False)[0] == 403)
c, _, b = req("GET", "/", puppy=False)
check("desktop page", c == 200 and b"PuppyRouter" in b)
check("path traversal", req("GET", "/../../../../etc/passwd")[0] in (400, 404))
for p in ("stat", "ps", "apps", "leds", "ls?p=/etc"):
    c, _, b = req("GET", "/api/" + p, cookie=tok)
    try:
        json.loads(b)
        ok = True
    except ValueError:
        ok = False
    check(f"{p} is valid JSON", c == 200 and ok, b[:300])

data = os.urandom(300000)
p = f"{WORK}/up load&ü.bin"
check("upload", req("PUT", "/api/put?p=" + q(p), data, tok)[0] == 200)
check("download matches", req("GET", "/api/get?p=" + q(p), cookie=tok)[2] == data)
check("empty upload", req("PUT", f"/api/put?p={WORK}/empty", b"", tok)[0] == 200)
check("mkdir inside", req("POST", f"/api/mkdir?p={WORK}/d1", cookie=tok)[0] == 200)
check("rename", req("POST", f"/api/mv?p={q(p)}&to={WORK}/d1/x", cookie=tok)[0] == 200)
check("rename will not overwrite", req("POST", f"/api/mv?p={WORK}/empty&to={WORK}/d1/x", cookie=tok)[0] == 500)
check("chmod", req("POST", f"/api/chmod?p={WORK}/d1/x&m=755", cookie=tok)[0] == 200)
e = json.loads(req("GET", f"/api/ls?p={WORK}/d1", cookie=tok)[2])["e"]
check("listing", e[0][0] == "x" and e[0][2] == 300000 and e[0][4] == 0o755, e)
check("rm -r", req("POST", f"/api/rm?p={WORK}/d1", cookie=tok)[0] == 200 and req("GET", f"/api/ls?p={WORK}/d1", cookie=tok)[0] == 404)
check("rm / refused", req("POST", "/api/rm?p=//", cookie=tok)[0] == 500)
s = conn()  # a dropped upload must leave the old file alone
s.sendall(f"PUT /api/put?p={WORK}/empty HTTP/1.1\r\nHost: a\r\nX-Puppy: 1\r\nCookie: puppy={tok}\r\nContent-Length: 1000\r\n\r\nhalf".encode())
time.sleep(1); s.close(); time.sleep(1)
names = [x[0] for x in json.loads(req("GET", f"/api/ls?p={WORK}", cookie=tok)[2])["e"]]
check("aborted upload cleaned up", "empty" in names and "empty.part" not in names, names)

old = json.loads(req("GET", "/api/conf", cookie=tok)[2])
for evil in ("LAN_IP='1'; reboot\n", "A=$(id)\n", "A='x''y'\n", "a='x'\n", "A='x", "='x'\n"):
    check(f"settings injection {evil!r}", req("POST", "/api/conf", evil.encode(), tok)[0] == 400)
check("settings round trip", req("POST", "/api/conf", old.encode(), tok)[0] == 200 and json.loads(req("GET", "/api/conf", cookie=tok)[2]) == old)
check("unknown action", req("POST", "/api/run?a=boot", cookie=tok)[0] == 400)
check("led name traversal", req("POST", "/api/led?n=../../x&b=1", cookie=tok)[0] == 400)
check("kill init refused", req("POST", "/api/kill?pid=1", cookie=tok)[0] == 400)
check("kill negative refused", req("POST", "/api/kill?pid=-1", cookie=tok)[0] == 400)

s, h, buf = ws(tok, origin="http://evil.example")
check("terminal refuses other origins", " 403 " in h, h)
s, h, buf = ws("f" * 32)
check("terminal needs a session", " 401 " in h, h)
s, h, buf = ws(tok)
check("terminal opens", " 101 " in h, h)
s.sendall(frame(b"\0stty size; echo mar''ker $((6*7))\n"))
o, _ = read_until(s, buf, b"marker 42")
check("shell answers at 30x90", b"30 90" in o and b"marker 42" in o, o)
s.sendall(frame(b"\x01" + struct.pack(">HH", 100, 40)) + frame(b"\0stty size\n"))
o, _ = read_until(s, buf, b"40 100")
check("resize", b"40 100" in o, o)
s.sendall(frame(b"\0seq 1 5000; echo do''ne\n"))
o, _ = read_until(s, buf, b"done", 40)
check("5000 lines of output", b"5000\r\n" in o and b"done" in o, len(o))
s.sendall(frame(b"hi", 9))
s.sendall(frame(b"\0exit\n"))
o, closed = read_until(s, buf, None, 8)
check("exit closes the terminal", closed, o)
many = [ws(tok) for _ in range(7)]
check("at most 6 terminals", sum(" 101 " in x[1] for x in many) == 6 and " 429 " in many[6][1], [x[1][:20] for x in many])
for x in many:
    x[0].close()
time.sleep(1.5)
shells = sum("-sh" in p[5] for p in json.loads(req("GET", "/api/ps", cookie=tok)[2]))
check("closed windows leave no shells behind", shells == 0, shells)

for junk in (b"\r\n\r\n", b"GET\r\n\r\n", b"A" * 9000, b"GET / HTTP/1.1\r\nContent-Length: -5\r\n\r\n",
             b"POST /api/login HTTP/1.1\r\nX-Puppy: 1\r\nContent-Length: 99999999\r\n\r\n",
             b"PUT /api/put?p=/ HTTP/1.1\r\nX-Puppy: 1\r\nContent-Length: 5\r\n\r\nhello",
             b"GET /%00%ff?p=%zz&&&=&p HTTP/1.1\r\n:\r\nCookie\r\n\r\n", os.urandom(4000)):
    s = conn()
    s.settimeout(1)
    try:
        s.sendall(junk)
        s.recv(1000)
    except OSError:
        pass
    s.close()
for junk in (b"\x82\xff" + b"\xff" * 200, b"\x82\x05hello", frame(b"\x01\0\0"), frame(b"\0" * 125)):
    s, h, buf = ws(tok)
    s.sendall(junk)
    time.sleep(.2)
    s.close()
check("survives garbage", req("GET", "/api/stat", cookie=tok)[0] == 200)
rs = []
ts = [threading.Thread(target=lambda: rs.append(req("GET", "/api/stat", cookie=tok)[0])) for _ in range(15)]
[t.start() for t in ts]
[t.join() for t in ts]
check("15 requests at once", rs.count(200) == 15, rs)

check("password change needs the old one", req("POST", "/api/passwd", b"wrong\nnewpassword", tok)[0] == 403)
check("password change", req("POST", "/api/passwd", f"{PW}\ntemporary1".encode(), tok)[0] == 200 and req("POST", "/api/login", PW.encode())[0] == 403)
check("password change back", req("POST", "/api/passwd", f"temporary1\n{PW}".encode(), tok)[0] == 200)
check("logout", req("POST", "/api/logout", cookie=tok)[0] == 200 and req("GET", "/api/stat", cookie=tok)[0] == 401)
r = [req("POST", "/api/login", b"guess%d" % i)[0] for i in range(7)]
check("password guessing is throttled", r[-1] == 429, r)
print(f"\n{bad} failed")
sys.exit(bad > 0)
