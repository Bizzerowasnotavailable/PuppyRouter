-- tty: tiny helpers for full-screen terminal programs.   local tty = require "tty"
local T = {}
function T.raw(tenths) -- keys arrive at once; key() waits at most `tenths`/10 s, or forever if nil
  os.execute(tenths and ("stty -icanon -echo min 0 time " .. tenths) or "stty -icanon -echo min 1 time 0")
  io.write("\27[?25l")
end
function T.done() os.execute("stty sane"); io.write("\27[?25h\27[0m\n") end
function T.size() local p = io.popen("stty size"); local r, c = p:read("n", "n"); p:close(); return r or 24, c or 80 end
local arrows = { A = "up", B = "down", C = "right", D = "left" }
function T.key()
  local k = io.read(1)
  if k == "\27" then
    local a = io.read(1)
    if a == "[" or a == "O" then return arrows[io.read(1)] or "?" end
    return "esc"
  end
  return k
end
function T.at(r, c, s) io.write("\27[", r, ";", c, "H", s) end
function T.clear() io.write("\27[2J\27[H") end
function T.flush() io.flush() end
-- best(game, score): remember and return the best score
function T.best(game, score, low)
  local path, t = "/root/.scores", {}
  local f = io.open(path)
  if f then for l in f:lines() do local g, s = l:match("^(%w+) (%d+)$"); if g then t[g] = tonumber(s) end end f:close() end
  if score and (not t[game] or (low and score < t[game]) or (not low and score > t[game])) then
    t[game] = score
    f = io.open(path, "w")
    if f then for g, s in pairs(t) do f:write(g, " ", s, "\n") end f:close() end
  end
  return t[game]
end
-- run(f): run a game and always give the terminal back, even after Ctrl-C or a bug
function T.run(f)
  local ok, e = pcall(f)
  T.done()
  if not ok and not tostring(e):find("interrupted") then print(e) end
end
return T
