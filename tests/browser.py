"""Drive a headless Firefox/LibreWolf through Marionette, with a throwaway profile."""
import base64, json, os, shutil, socket, subprocess, tempfile, time


class Browser:
    def __init__(self, w=1280, h=800):
        self.dir = tempfile.mkdtemp(prefix="puppy-browser-")
        open(self.dir + "/user.js", "w").write("".join(f'user_pref("{k}", {json.dumps(v)});\n' for k, v in {
            "marionette.port": 2929, "dom.security.https_only_mode": False, "dom.security.https_first": False, "privacy.resistFingerprinting": False, "browser.shell.checkDefaultBrowser": False,
            "browser.startup.homepage": "about:blank", "app.update.enabled": False, "datareporting.policy.dataSubmissionEnabled": False}.items()))
        exe = next(x for x in ("firefox", "librewolf") if shutil.which(x))
        self.p = subprocess.Popen([exe, "--headless", "--marionette", "--no-remote", "--profile", self.dir, "--width", str(w), "--height", str(h)],
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(100):
            try:
                self.s = socket.create_connection(("127.0.0.1", 2929), 60)
                break
            except OSError:
                time.sleep(.3)
        self.buf, self.n = b"", 0
        self.recv()
        self("WebDriver:NewSession", capabilities={"alwaysMatch": {}})
        self("WebDriver:SetWindowRect", width=w, height=h)

    def recv(self):
        while b":" not in self.buf:
            self.buf += self.s.recv(65536)
        n, _, self.buf = self.buf.partition(b":")
        while len(self.buf) < int(n):
            self.buf += self.s.recv(1 << 20)
        m, self.buf = self.buf[:int(n)], self.buf[int(n):]
        return json.loads(m)

    def __call__(self, cmd, **a):
        self.n += 1
        m = json.dumps([0, self.n, cmd, a]).encode()
        self.s.sendall(b"%d:%s" % (len(m), m))
        r = self.recv()
        if r[2]:
            raise RuntimeError(r[2]["error"] + ": " + r[2]["message"])
        return r[3]

    def go(self, url):
        self("WebDriver:Navigate", url=url)

    def js(self, code):
        """run code in the page itself (its let/const globals are invisible to WebDriver scripts)"""
        wrap = ("const s=document.createElement('script');s.textContent=arguments[0];document.head.append(s);s.remove();"
                "const r=document.documentElement.getAttribute('data-r');document.documentElement.removeAttribute('data-r');return r")
        page = "(()=>{let r;try{r={v:(()=>{" + code + "\n})()}}catch(e){r={e:String(e)}};document.documentElement.setAttribute('data-r',JSON.stringify(r))})()"
        r = json.loads(self("WebDriver:ExecuteScript", script=wrap, args=[page])["value"])
        if "e" in r:
            raise RuntimeError(r["e"])
        return r.get("v")

    def wait(self, cond, t=15):
        end = time.time() + t
        while time.time() < end:
            try:
                if self.js("return !!(" + cond + ")"):
                    return True
            except RuntimeError:
                pass
            time.sleep(.15)
        raise TimeoutError(cond)

    def shot(self, path):
        open(path, "wb").write(base64.b64decode(self("WebDriver:TakeScreenshot", full=False)["value"]))

    def mouse(self, *acts):
        """("move",x,y) ("down",b) ("up",b) ("wait",ms)"""
        t = {"move": lambda x, y: dict(type="pointerMove", x=int(x), y=int(y), duration=40), "down": lambda b=0: dict(type="pointerDown", button=b),
             "up": lambda b=0: dict(type="pointerUp", button=b), "wait": lambda ms: dict(type="pause", duration=ms)}
        self("WebDriver:PerformActions", actions=[dict(type="pointer", id="m", parameters={"pointerType": "mouse"}, actions=[t[a[0]](*a[1:]) for a in acts])])

    def center(self, expr):
        return self.js(f"const r=({expr}).getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]")

    def click(self, expr, button=0, n=1):
        x, y = self.center(expr)
        self.mouse(("move", x, y), *[a for _ in range(n) for a in (("down", button), ("up", button))])

    def drag(self, x, y, dx, dy):
        self.mouse(("move", x, y), ("down",), ("move", x + dx / 2, y + dy / 2), ("move", x + dx, y + dy), ("up",))

    def keys(self, text):
        self("WebDriver:PerformActions", actions=[dict(type="key", id="k", actions=[a for c in text for a in (dict(type="keyDown", value=c), dict(type="keyUp", value=c))])])

    def close(self):
        self.p.terminate()
        self.p.wait(20)
        shutil.rmtree(self.dir, ignore_errors=True)
