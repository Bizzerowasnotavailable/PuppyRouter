#!/usr/bin/env python3
"""Use the desktop like a person would, against the emulator.  usage: test_desktop.py URL PASSWORD SHOTDIR [--fresh]"""
import os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from browser import Browser

URL, PW, SHOTS = sys.argv[1:4]
os.makedirs(SHOTS, exist_ok=True)
bad = 0
ENTER, ESC, UP, DOWN, BKSP = "\ue007", "\ue00c", "\ue013", "\ue015", "\ue003"
TOP = "wins.find(w=>w.el.classList.contains('top'))"


def step(name, f):
    global bad
    try:
        f()
        print("PASS", name, flush=True)
    except Exception as e:
        bad += 1
        print("FAIL", name, "-", str(e)[:300], flush=True)
        b.shot(f"{SHOTS}/fail-{name.replace(' ', '-')}.png")


b = Browser(1280, 880)
term = lambda: b.js(f"return [...{TOP}.body.querySelectorAll('.term div')].map(d=>d.textContent.trimEnd()).join('\\n')")
seen = lambda t, s=20: b.wait(f"{TOP}?.body.textContent.includes({t!r})", s)
button = lambda t: f"[...({TOP}).el.querySelectorAll('button')].find(x=>x.textContent==={t!r}||x.getAttribute('aria-label')==={t!r})"
dock = lambda t: f"document.querySelector('#dock [title=\"{t}\"]')"


def login():
    b.go(URL)
    b.wait("document.querySelector('#login input')", 30)
    if "--fresh" in sys.argv:
        b.shot(SHOTS + "/welcome.png")
        b.keys(PW)
        b.click("document.querySelectorAll('#login input')[1]")
    b.keys(PW + ENTER)
    b.wait("document.querySelector('#dock') && wins.length", 30)
    b.js("window.E=[];window.onerror=(...a)=>{E.push(a.join(' '))};window.onunhandledrejection=e=>E.push(String(e.reason))")
    seen("root@puppy")


def terminal():
    b.keys("echo $((6*7)) woofs; uname -a" + ENTER)
    seen("42 woofs"); seen("Linux puppy")
    b.keys("vi /tmp/x" + ENTER)
    seen("/tmp/x")
    b.keys("ihello from vi" + ESC); time.sleep(.5); b.keys(":wq" + ENTER)
    time.sleep(1)
    b.keys("clear; cat /tmp/x; ls --color /" + ENTER)
    seen("hello from vi"); seen("proc")


def doom():
    wad = sys.argv[sys.argv.index("--doom") + 1]
    proc = "window.P=null;get('ps').then(l=>P=l.find(x=>x[5].includes('/usr/bin/doom')));get('stat').then(s=>window.S=s)"
    colours = "new Set(new Uint32Array(document.querySelector('.doom canvas').getContext('2d').getImageData(0,0,320,200).data.buffer)).size"
    b.js("while(wins.length)wins[0].close();doom()")
    b.wait("document.querySelector('.doom input')")
    e = b("WebDriver:FindElement", using="css selector", value=".doom input")["value"]
    b("WebDriver:ElementSendKeys", id=list(e.values())[0], text=wad)
    t = time.time()
    b.wait(f"document.querySelector('.doom canvas') && {colours} > 20", 60)
    print(f"     title screen after {time.time() - t:.1f} s")
    time.sleep(1); b.shot(SHOTS + "/doom-title.png")
    b.js("window.FR=0;const o=WebSocket.prototype.send;WebSocket.prototype.send=function(d){if(d.length===3&&d[1]===2)FR++;return o.call(this,d)}")
    b.js("window.SN=0;const o=AudioBufferSourceNode.prototype.start;AudioBufferSourceNode.prototype.start=function(){SN++;return o.call(this)}")
    b.js("document.querySelector('.doom canvas').focus()")
    for k in (ESC, ENTER, ENTER, ENTER):   # menu, new game, first episode, middle difficulty
        b.keys(k); time.sleep(.8)
    time.sleep(3); b.shot(SHOTS + "/doom-start.png")
    shot = "return Array.from(document.querySelector('.doom canvas').getContext('2d').getImageData(0,0,320,160).data.filter((x,i)=>i%401===0)).join()"
    before = b.js(shot); f, t = b.js("return FR"), time.time(); b.js(proc); b.wait("P"); c0 = b.js("return [P[4],S.cpu]")
    hold = lambda k, s: b("WebDriver:PerformActions", actions=[dict(type="key", id="k", actions=[dict(type="keyDown", value=k), dict(type="pause", duration=int(s * 1000)), dict(type="keyUp", value=k)])])
    hold(UP, 2); hold("\ue014", .7); hold("\ue009", .6); hold("w", 1)
    dt = time.time() - t; n = b.js("return FR") - f
    b.js(proc); b.wait("P"); time.sleep(.3); c1 = b.js("return [P[4],S.cpu]"); m = b.js("return [P[3],S.mem]")
    print(f"     {n / dt:.0f} frames per second; Doom used {(c1[0] - c0[0]) / dt:.0f}% of the emulated CPU and {m[0]} KB; {m[1][1]} KB of memory still free; {b.js('return SN')} sounds")
    b.shot(SHOTS + "/doom.png")
    assert before != b.js(shot), "the picture did not change"
    assert b.js("return SN") > 2, "no sounds"
    b.keys("iddqd"); time.sleep(.5)
    b.js("wins.find(w=>w.app==='doom').close()"); time.sleep(1.5)
    b.js(proc.replace("P=null", "P=0").replace("P=l", "P=!l")); b.wait("P===true||P===false", 10)
    b.js("doom()")   # the browser remembers the data file
    b.wait(f"document.querySelector('.doom canvas') && {colours} > 20", 60)
    b.js("wins.find(w=>w.app==='doom').close()"); time.sleep(1.5)
    b.js("window.Q=null;get('ps').then(l=>Q=l.filter(x=>x[5].includes('/usr/bin/doom')).length)"); b.wait("Q===0", 10)


def write_program():
    b.click(dock("Editor"))
    b.wait(f"{TOP}?.title==='Untitled'")
    b.keys("#!/usr/bin/lua" + ENTER + "print('two plus two is ' .. 2 + 2)" + ENTER)
    b.click(button("Run"))
    b.wait(f"{TOP}?.title==='Save as'")
    b.js(f"{TOP}.el.querySelector('input').value=''")
    b.click(f"{TOP}.el.querySelector('input')")
    b.keys("bin/sum" + ENTER)
    seen("two plus two is 4", 30)
    b.click(button("Close"))
    b.wait("wins.some(w=>w.title==='sum')")
    b.js("wins.find(w=>w.title==='sum').close()")


def files():
    b.click(dock("Files"))
    row = lambda n: f"[...{TOP}.body.querySelectorAll('tbody tr')].find(r=>r.cells[0].textContent==={n!r})"
    b.wait(row("bin"))
    b.click(row("bin"), n=2)
    b.wait(row("sum"))
    b.click(row("sum"), button=2)
    b.wait("document.querySelector('.menu')")
    b.click("[...document.querySelectorAll('.menu li')].find(l=>l.textContent==='Rename…')")
    b.wait(f"{TOP}?.title==='Rename'")
    b.js(f"{TOP}.el.querySelector('input').value='adder'")
    b.keys(ENTER)
    b.wait("wins.some(w=>w.app==='files'&&w.body.textContent.includes('adder'))")
    b.js("wins.find(w=>w.app==='files').focus()")
    b.click(row("adder"), button=2)
    b.click("[...document.querySelectorAll('.menu li')].find(l=>l.textContent==='Delete…')")
    b.wait(f"{TOP}?.title==='Delete'")
    b.keys(ENTER)
    b.wait("!wins.find(w=>w.app==='files').body.textContent.includes('adder')")


def window_moves():
    b.js("wins.find(w=>w.app==='files').focus()")
    x, y = b.center(f"{TOP}.b")
    r = "const r={}.el.getBoundingClientRect();return [r.left,r.top,r.width,r.height]".format(TOP)
    a = b.js(r); b.drag(x, y, 200, 130); c = b.js(r)
    assert abs(c[0] - a[0] - 200) < 3 and abs(c[1] - a[1] - 130) < 3, (a, c)
    x, y = b.center(f"{TOP}.el.querySelector('.rs i:last-child')")
    b.drag(x, y, 60, 40); d = b.js(r)
    assert abs(d[2] - c[2] - 60) < 3 and abs(d[3] - c[3] - 40) < 3, (c, d)
    b.click(button("Miniaturize")); b.wait("document.querySelector('#mini .tile')")
    b.click("document.querySelector('#mini .tile')", n=2); b.wait("!document.querySelector('#mini .tile')")
    n = b.js("return wins.length")
    b.click("document.querySelector('#clip [aria-label=\"Next workspace\"]')")
    b.wait("ws===1 && wins.every(w=>w.el.hidden)")
    b.click("document.querySelector('#clip [aria-label=\"Previous workspace\"]')")
    b.wait("ws===0 && wins.some(w=>!w.el.hidden)")
    assert n == b.js("return wins.length")


def settings():
    t = time.time()
    b.click(dock("Settings"))
    seen("Hand out addresses")
    print(f"     settings opened in {time.time() - t:.1f} s"); seen("Internet: Connected as")
    for t in ("Wi-Fi", "System", "Desktop", "Firmware"):
        b.click(button(t)); time.sleep(.8)
        assert b.js(f"return {TOP}.app") == "prefs", b.js(f"return {TOP}.body.textContent")
    seen("free of")
    b.click(button("Network")); seen("Router address")
    i = f"{TOP}.body.querySelector('.form input')"
    b.js(f"{i}.value='rex'"); b.click(button("Save and apply"))
    b.wait(f"{TOP}?.title==='Settings saved'"); b.keys(ENTER)
    time.sleep(4)
    b.wait("wins.length", 30)
    b.js("window.H='';get('stat').then(s=>H=s.host)"); b.wait("H==='rex'", 20)
    b.js("window.D=0;wins.find(w=>w.app==='prefs').go('Network').then(()=>D=1)"); b.wait("D")
    b.js("wins.find(w=>w.app==='prefs').focus()")
    b.js(f"{i}.value='puppy'"); b.click(button("Save and apply"))
    b.wait(f"{TOP}?.title==='Settings saved'"); b.keys(ENTER); time.sleep(4)
    b.js("H='';get('stat').then(s=>H=s.host)"); b.wait("H==='puppy'", 20)
    b.js("wins.find(w=>w.app==='prefs').close()")


def phone():
    b("WebDriver:SetWindowRect", width=500, height=800)
    b.js("while(wins.length)wins[0].close();monitor();settings()"); seen("Hand out addresses")
    hit = b.js("return wins.every(w=>[...w.bar.querySelectorAll('button')].every(x=>{w.raise();const r=x.getBoundingClientRect();return document.elementFromPoint(r.left+8,r.top+8).closest('button')===x}))")
    b.shot(SHOTS + "/phone.png")
    b("WebDriver:SetWindowRect", width=1280, height=880)
    assert hit, "window buttons are covered"


def picture():
    b.js("while(wins.length)wins[0].close();setBg(0)")
    b.js("terminal()"); seen("root@puppy")
    b.keys("puppy info" + ENTER); seen("WAN", 20)
    b.js("wins[0].el.style.left='90px';wins[0].el.style.top='300px';monitor();"); time.sleep(9)
    b.js("wins[1].el.style.left='560px';wins[1].el.style.top='30px';programs();wins[2].el.style.left='760px';wins[2].el.style.top='420px';files('/usr/share');wins[3].mini();wins[0].focus()")
    time.sleep(2.5); b.shot(SHOTS + "/desktop.png")


def no_errors():
    e = b.js("return E")
    assert not e, e


try:
    for name, f in list(globals().items()):
        if name in ("login", "doom", "no_errors") if "--doom" in sys.argv else name in ("login", "terminal", "write_program", "files", "window_moves", "settings", "phone", "picture", "no_errors"):
            step(name.replace("_", " "), f)
finally:
    b.close()
print(f"\n{bad} failed")
sys.exit(bad > 0)
