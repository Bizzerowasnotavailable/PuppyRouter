"""Boot the emulator and talk to its serial console."""
import os, re, signal, subprocess, sys, time, select
TOP = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class VM:
    def __init__(self, image=None, **env):
        self.p = subprocess.Popen([TOP + "/tests/vm.sh"] + (["new", image] if image else ["run"]), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.STDOUT, env={**os.environ, **env}, start_new_session=True)
        self.log = ""

    def expect(self, pat, t=60):
        """wait for a regex in new output, return everything before and including it"""
        end = time.time() + t
        while time.time() < end:
            m = re.search(pat, self.log)
            if m:
                out, self.log = self.log[:m.end()], self.log[m.end():]
                return out
            if select.select([self.p.stdout], [], [], .5)[0]:
                d = os.read(self.p.stdout.fileno(), 65536)
                if not d:
                    raise EOFError("emulator ended: " + self.log[-500:])
                self.log += d.decode("latin1").replace("\r", "")
        raise TimeoutError(f"no {pat!r} in: ...{self.log[-1500:]}")

    def send(self, s):
        self.p.stdin.write(s.encode()); self.p.stdin.flush()

    def login(self, pw):
        self.send("\n"); self.expect("login: "); self.send("root\n"); self.expect("assword: "); self.send(pw + "\n")
        self.expect(r"root@\S+.*# ")
        self.send("stty cols 900\n"); self.expect(r"root@\S+.*# ")

    def run(self, cmd, t=60):
        self.send(cmd + "; echo \"<<$?>>\"\n")
        self.expect(r"echo \"<<\$\?>>\"\n", t)
        out = self.expect(r"<<\d+>>", t)
        text = re.sub(r"\x1b\[[0-9;?]*[a-zA-Z]", "", out[:out.rindex("<<")])
        return text[text.rfind('<<$?>>"') + 7 if '<<$?>>"' in text else 0:].strip(), int(out[out.rindex("<<") + 2:-2])

    def stop(self):
        try:
            os.killpg(self.p.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        self.p.wait(10)
