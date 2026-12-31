-- Headless probes for ISA.md, run inside a real startup (init.lua, plugins, filetype
-- detection, shada) so they see what your editor sees:
--   NVIM_APPNAME=ulvim PROBE='<check> [args...]' nvim --headless +'luafile tests/probe.lua'
-- Exit 0 = pass. tests/run.ts runs every ISA row this way.

local C = {}
-- Everything a probe writes goes into one folder the system hands out new, and that folder alone is deleted when Neovim
-- exits (ISC-254). It sits in the state folder because a file in a temp folder keeps no undo and no history (ISC-171).
vim.fn.mkdir(vim.fn.stdpath("state"), "p")
local tmpdir = assert(vim.uv.fs_mkdtemp(vim.fn.stdpath("state") .. "/probe-XXXXXX"))
vim.api.nvim_create_autocmd("VimLeave", { callback = function() vim.fn.delete(tmpdir, "rf") end })
local made = 0
local function fresh(name) -- a path in there that nothing has used yet
	made = made + 1
	return ("%s/%s%d"):format(tmpdir, name, made)
end
-- Probes never touch your real history, undo files or saved look: they have their own.
local undodir = vim.o.undodir
vim.o.shadafile = tmpdir .. "/probe.shada"
vim.o.undodir = tmpdir .. "/undo"
vim.fn.mkdir(vim.o.undodir)
vim.g.ulvim_open_history = tmpdir .. "/open-history.jsonl"
require("ulvim.colors").state_file = tmpdir .. "/theme"
-- Nor your clipboard: + is a register of their own (ISC-244).
local clip = { {}, "v" }
local function copy(l, kind) clip = { l, kind } end
vim.g.clipboard = { name = "probe", copy = { ["+"] = copy, ["*"] = copy }, paste = { ["+"] = function() return clip end, ["*"] = function() return clip end } }

local function keys(s, mode) vim.api.nvim_feedkeys(vim.keycode(s), mode or "mtx", false) end
local function lines() return vim.api.nvim_buf_get_lines(0, 0, -1, false) end
local function md(content, name)
	local path = (name and tmpdir .. "/" .. name or fresh("p")) .. ".md"
	vim.fn.writefile(content or { "" }, path)
	vim.cmd("silent edit! " .. vim.fn.fnameescape(path))
	return path
end
local function wait(ms, cond) return vim.wait(ms, cond or function() return false end, 20) end
local function maprhs(mode, lhs)
	local m = vim.fn.maparg(lhs, mode, false, true)
	if vim.tbl_isempty(m) then return nil end
	return m.rhs or ("<lua> " .. (m.desc or ""))
end
local function eq(a, b, what) return a == b, string.format("%s: got %s, want %s", what or "value", vim.inspect(a), vim.inspect(b)) end

-- options -------------------------------------------------------------------
C["opt"] = function(name, ...)
	local v, want = vim.o[name], table.concat({ ... }, " ") -- a value may hold spaces
	if want == "" then return false, "no expected value given for " .. name end
	if type(v) == "number" then want = tonumber(want) elseif type(v) == "boolean" then want = want == "true" end
	return eq(v, want, name)
end
C["opt-md"] = function(name, want) md() return C.opt(name, want) end
C["opt-has"] = function(name, part) return vim.o[name]:find(part, 1, true) ~= nil, name .. "=" .. vim.o[name] end
C["spell-off"] = function()
	md()
	vim.cmd("doautocmd FileType markdown")
	vim.cmd("doautocmd BufEnter")
	return eq(vim.wo.spell, false, "spell")
end

-- maps ----------------------------------------------------------------------
C["map"] = function(mode, lhs, contains)
	local rhs = maprhs(mode, lhs)
	if not rhs then return false, lhs .. " unmapped in " .. mode end
	if contains and not rhs:find(contains, 1, true) then return false, lhs .. " -> " .. rhs end
	return true, lhs .. " -> " .. rhs
end
C["map-rhs"] = function(modes, lhs, want)
	for m in modes:gmatch(".") do
		local rhs = maprhs(m, lhs)
		if rhs ~= want then return false, string.format("%s %s -> %s, want %s", m, lhs, tostring(rhs), want) end
	end
	return true, lhs
end
C["unmapped"] = function(mode, lhs) return maprhs(mode, lhs) == nil, lhs .. " in " .. mode end
C["no-git-add-all"] = function()
	for _, m in ipairs({ "n", "i", "x", "v", "o", "t", "c" }) do
		for _, k in ipairs(vim.api.nvim_get_keymap(m)) do
			local rhs = (k.rhs or "") .. (k.desc or "")
			if rhs:match("git add %.") or rhs:match("git add %-A") then return false, m .. " " .. k.lhs end
		end
	end
	return true, "none"
end

-- typing ----------------------------------------------------------------------
C["feed"] = function(mode, seq, what, want)
	md({ "hello world" })
	if mode == "i" then keys("A" .. seq) elseif mode == "n" then keys(seq) end
	if what == "mode" then return eq(vim.api.nvim_get_mode().mode, want, "mode") end
	if what == "line" then
		keys("<Esc>")
		return eq(vim.api.nvim_get_current_line(), "hello world" .. want, "line")
	end
	if what == "empty" then return eq(table.concat(lines(), ""), "", "buffer") end
end
C["jl-insert"] = function()
	local p = md({ "x" })
	local quit = false
	vim.api.nvim_create_autocmd("QuitPre", { callback = function() quit = true error("probe: stop quit") end })
	pcall(keys, "Ay<Esc>")
	pcall(keys, "ijl")
	return quit and vim.fn.readfile(p)[1] == "yx" or quit, "quit=" .. tostring(quit)
end
C["jl-normal"] = function()
	md({ "x" })
	local quit = false
	vim.api.nvim_create_autocmd("QuitPre", { callback = function() quit = true error("probe: stop quit") end })
	pcall(keys, "jl")
	return quit, "quit=" .. tostring(quit)
end
C["md-key"] = function(mode, lhs, mark)
	if mode == "n" then
		md({ "hello world" })
		keys("w" .. lhs)
		return eq(vim.api.nvim_get_current_line(), "hello " .. mark .. "world" .. mark, "line")
	end
	md({ "say  hello  now" })
	keys("0fhv5l" .. lhs) -- selects "hello " with the trailing space
	return eq(vim.api.nvim_get_current_line(), "say  " .. mark .. "hello" .. mark .. "  now", "line")
end
-- A selection holding a control byte and key notation is wrapped as text (ISC-172): typed
-- through a command string, the ESC would leave insert mode and run the rest as commands.
C["wrap-literal"] = function()
	local body = "a\27b<CR>c<Esc>"
	md({ "say " .. body .. "  now" })
	vim.api.nvim_win_set_cursor(0, { 1, 4 })
	keys("v" .. vim.fn.strchars(body) .. "l<leader>b") -- the body plus one trailing space
	local want = "say **" .. body .. "**  now"
	local got = lines()
	if #got ~= 1 then return false, "lines: " .. vim.inspect(got) end
	if vim.api.nvim_get_mode().mode ~= "n" then return false, "mode " .. vim.api.nvim_get_mode().mode end
	return eq(got[1], want, "line")
end
-- The cursor sits between two words: the next one is wrapped and the gap stays (ISC-225).
C["wrap-between"] = function()
	local cases = {
		{ "one two", 3, "b", "one **two**" }, { "one two", 3, "i", "one *two*" }, { "one two", 3, "q", 'one "two"' },
		{ "one   two", 4, "b", "one   **two**" }, { "one - two", 4, "b", "one - **two**" }, { "one two ", 7, "b", "one two " },
	}
	for _, c in ipairs(cases) do
		md({ c[1] })
		vim.api.nvim_win_set_cursor(0, { 1, c[2] })
		keys("<leader>" .. c[3])
		if lines()[1] ~= c[4] then return eq(lines()[1], c[4], ("%q at %d with %s"):format(c[1], c[2], c[3])) end
	end
	return true, #cases .. " cases"
end
-- Cmd-z and Cmd-Shift-z in visual mode undo and redo (ISC-229): a bare u there lowercases the selection.
C["visual-undo"] = function()
	md({ "HELLO world" })
	keys("A!<Esc>")
	keys("0viw<D-z>")
	local undone, mode = lines()[1], vim.api.nvim_get_mode().mode
	keys("0viw<D-S-z>")
	return undone == "HELLO world" and mode == "n" and lines()[1] == "HELLO world!", ("undo -> %s (mode %s), redo -> %s"):format(undone, mode, lines()[1])
end
C["list-continue"] = function(kind)
	md({ kind == "bullet" and "- item" or "1. item" })
	keys("A<CR>next<Esc>")
	local want = kind == "bullet" and "- next" or "2. next"
	return eq(lines()[2], want, "second line")
end
C["surround"] = function(what)
	if what == "add" then md({ "hello" }) keys("<leader>siw)") return eq(lines()[1], "(hello)", "add") end
	if what == "delete" then md({ "(hello)" }) keys("l<leader>sd)") return eq(lines()[1], "hello", "delete") end
	if what == "replace" then md({ "(hello)" }) keys("l<leader>sr)]") return eq(lines()[1], "[hello]", "replace") end
	local want = { B = "**w**", I = "*w*", c = "`w`" }
	for id, out in pairs(want) do
		if what == "md-add" then
			md({ "w" })
			keys("<leader>siw" .. id)
			if lines()[1] ~= out then return false, id .. " add -> " .. lines()[1] end
		else
			md({ out })
			keys((id == "B" and "ll" or "l") .. "<leader>sd" .. id)
			if lines()[1] ~= "w" then return false, id .. " delete -> " .. lines()[1] end
		end
	end
	return true, what
end
C["textobj"] = function()
	md({ [[say 'hello' now]] })
	keys("fhciqbye<Esc>")
	return eq(lines()[1], [[say 'bye' now]], "ciq")
end
C["pairs"] = function(what)
	md({ "" })
	if what == "open" then keys("i(x<Esc>") return eq(lines()[1], "(x)", "open") end
	if what == "skip" then keys("i(x)<Esc>") return eq(lines()[1], "(x)", "skip") end
	keys("idon't<Esc>")
	return eq(lines()[1], "don't", "contraction")
end
C["no-popup"] = function()
	md({ "hello world" })
	keys("Ahel")
	local shown = vim.fn.pumvisible()
	keys("<C-n>")
	shown = shown + vim.fn.pumvisible()
	keys("<Esc>")
	return shown == 0 and not vim.o.autocomplete, "pumvisible=" .. shown .. " autocomplete=" .. tostring(vim.o.autocomplete)
end
C["jk-screenlines"] = function()
	local down, why = C["map-rhs"]("n", "j", "v:count == 0 ? 'gj' : 'j'")
	if not down then return false, why end
	return C["map-rhs"]("n", "k", "v:count == 0 ? 'gk' : 'k'")
end

-- files and history ------------------------------------------------------------
C["autosave"] = function()
	local p = md({ "a" })
	keys("Ab<Esc>")
	vim.api.nvim_exec_autocmds("InsertLeave", { buffer = 0 })
	wait(2500, function() return vim.fn.readfile(p)[1] == "ab" end)
	return eq(vim.fn.readfile(p)[1], "ab", "disk")
end
-- Another program changes the file while the buffer has unsaved edits. Its text is as long as the
-- buffer's, so size never tells the two apart. `gone` is a file that must stay deleted, and `late` a
-- change that comes after the edit.
C["autosave-no-clobber"] = function(only) -- a case number runs just that one
	local theirs = { "them" }
	local function replace(p) -- a new file with the old one's time
		vim.fn.writefile(theirs, p .. ".new")
		vim.system({ "touch", "-r", p, p .. ".new" }):wait()
		vim.uv.fs_rename(p .. ".new", p)
	end
	local cases = {
		{ "later", function(p) vim.uv.sleep(1100) vim.fn.writefile(theirs, p) end },
		{ "same second", function(p) vim.fn.writefile(theirs, p) end },
		{ "older", function(p) vim.fn.writefile(theirs, p) vim.uv.fs_utime(p, 1e9, 1e9) end },
		{ "same time, new file", replace },
		{ "appeared", function(p) vim.fn.writefile(theirs, p) end, new = true },
		{ "in place, time put back", function(p)
			vim.fn.writefile({}, p .. ".time")
			vim.system({ "touch", "-r", p, p .. ".time" }):wait()
			vim.fn.writefile(theirs, p)
			vim.system({ "touch", "-r", p .. ".time", p }):wait()
		end, late = true },
		{ "deleted", function(p) vim.fn.delete(p) end, gone = true },
		{ "copy saved elsewhere", function(p) replace(p) vim.cmd("silent write " .. vim.fn.fnameescape(p .. ".copy")) end, late = true },
		{ "deleted in the moment after a save", function(p)
			local group = vim.api.nvim_create_augroup("probe_race", { clear = true })
			vim.api.nvim_create_autocmd("BufWritePost", { group = group, callback = function() vim.fn.delete(p) end })
			package.loaded["ulvim.autocmds"] = nil
			require("ulvim.autocmds")
			vim.cmd("silent write")
			vim.api.nvim_del_augroup_by_id(group)
		end, gone = true },
		{ "in the moment after a save", function(p)
			-- Their write lands between Neovim's and ULVim's look at the file: same length, time put back.
			local group = vim.api.nvim_create_augroup("probe_race", { clear = true })
			vim.api.nvim_create_autocmd("BufWritePost", { group = group, callback = function()
				vim.fn.writefile({}, p .. ".time")
				vim.system({ "touch", "-r", p, p .. ".time" }):wait()
				vim.fn.writefile(theirs, p)
				vim.system({ "touch", "-r", p .. ".time", p }):wait()
			end })
			package.loaded["ulvim.autocmds"] = nil
			require("ulvim.autocmds") -- set up again, so its look comes after theirs
			vim.cmd("silent write")
			vim.api.nvim_del_augroup_by_id(group)
		end },
	}
	local bad = {}
	cases = only and { cases[tonumber(only)] } or cases
	for _, c in ipairs(cases) do
		local p
		if c.new then
			p = fresh("new") .. ".md"
			vim.cmd("silent edit " .. vim.fn.fnameescape(p))
		else
			p = md({ "mine" })
		end
		if c.late then keys("Ax<Esc>") end
		c[2](p)
		if not c.late then keys("Ax<Esc>") end
		vim.api.nvim_exec_autocmds("InsertLeave", { buffer = 0 })
		wait(1600)
		local disk = vim.fn.filereadable(p) == 1 and vim.fn.readfile(p)[1] or nil
		if disk ~= (not c.gone and "them" or nil) or (c.gone and vim.uv.fs_lstat(p)) then table.insert(bad, c[1] .. ": disk has " .. vim.inspect(disk or vim.uv.fs_lstat(p))) end
		vim.cmd("silent bwipeout!")
	end
	if not only then
		-- What Neovim wrote is recognized in every file format, or auto-save would stop after the first save.
		for i, o in ipairs({
			{}, { fileformat = "dos" }, { fileformat = "mac" }, { fixendofline = false, endofline = false }, { fixendofline = false, endoffile = true },
			{ binary = true, endofline = false }, { bomb = true }, { fileencoding = "latin1" }, { fileencoding = "cp1252", fileformat = "dos" },
			{ fileencoding = "utf-16", bomb = true }, { fileencoding = "utf-16le", bomb = true }, { fileencoding = "utf-16le" }, { fileencoding = "ucs-4" }, { empty = true },
		}) do
			local p = md({ "é", "b" })
			if o.empty then vim.cmd("normal! ggdG") o.empty = nil end
			for k, v in pairs(o) do vim.bo[k] = v end
			vim.cmd("silent write!")
			if require("ulvim.disk")(p) ~= vim.b.ulvim_disk then table.insert(bad, "format " .. i .. " is not recognized after a save: " .. vim.inspect(o)) end
			vim.cmd("silent bwipeout!")
		end
		-- Nothing and one empty line look alike in a buffer. Either one turned into the other right after a save is theirs.
		for _, c in ipairs({ { "one empty line, emptied", { "" }, {} }, { "empty, given a line", {}, { "" } } }) do
			local p = fresh("blank") .. ".md"
			vim.fn.writefile(c[2], p)
			vim.cmd("silent edit " .. vim.fn.fnameescape(p))
			local group = vim.api.nvim_create_augroup("probe_race", { clear = true })
			vim.api.nvim_create_autocmd("BufWritePost", { group = group, callback = function() vim.fn.writefile(c[3], p) end })
			package.loaded["ulvim.autocmds"] = nil
			require("ulvim.autocmds")
			vim.cmd("silent write")
			vim.api.nvim_del_augroup_by_id(group)
			-- Asked of the guard itself: a write it let through would stop at Neovim's own prompt.
			if require("ulvim.disk")(p) == vim.b.ulvim_disk then table.insert(bad, c[1] .. " right after a save: taken for ours") end
			vim.cmd("silent bwipeout!")
		end
		-- A save with its own ++bin, ++ff or ++enc is never taken for a known one; the next plain save is.
		for _, how in ipairs({ "++bin", "++ff=mac", "++enc=latin1" }) do
			local p = md({ "é" })
			vim.cmd("silent write! " .. how)
			if require("ulvim.disk")(p) == vim.b.ulvim_disk then table.insert(bad, how .. ": taken for known") end
			vim.cmd("silent write!")
			if require("ulvim.disk")(p) ~= vim.b.ulvim_disk then table.insert(bad, "a plain save after " .. how .. " is not recognized") end
			vim.cmd("silent bwipeout!")
		end
		-- The guard lets go again: a buffer that reloaded the other program's text saves its next two edits.
		local p = md({ "mine" })
		wait(100)
		vim.fn.writefile({ "theirs" }, p)
		wait(2000, function() return lines()[1] == "theirs" end)
		for _, want in ipairs({ "theirsx", "theirsxx" }) do
			keys("Ax<Esc>")
			vim.api.nvim_exec_autocmds("InsertLeave", { buffer = 0 })
			wait(2500, function() return vim.fn.readfile(p)[1] == want end)
			if vim.fn.readfile(p)[1] ~= want then table.insert(bad, "after a reload: disk has " .. vim.inspect(vim.fn.readfile(p)[1]) .. ", want " .. want) break end
		end
	end
	return #bad == 0, #bad == 0 and #cases .. " of " .. #cases .. " cases keep the other program's text" or table.concat(bad, "; ")
end
C["undofile"] = function()
	local p = md({ "one" })
	keys("Atwo<Esc>")
	vim.cmd("silent write")
	vim.cmd("silent bwipeout!")
	vim.cmd("silent edit " .. vim.fn.fnameescape(p))
	keys("u")
	return lines()[1] == "one" and undodir == vim.fn.expand("~/.neovim_undo/"), ("after undo: %s, undodir %s"):format(lines()[1], undodir)
end
C["last-loc"] = function()
	local p = md({ "1", "2", "3", "4", "5" })
	vim.api.nvim_win_set_cursor(0, { 4, 0 })
	vim.cmd("silent write")
	vim.cmd("silent wshada!") -- the '" mark persists through shada, as across sessions
	vim.cmd("silent bwipeout")
	vim.cmd("silent rshada!")
	vim.cmd("silent edit " .. vim.fn.fnameescape(p))
	return eq(vim.api.nvim_win_get_cursor(0)[1], 4, "cursor line")
end
C["history-log"] = function()
	local f = vim.g.ulvim_open_history
	local before = vim.fn.filereadable(f) == 1 and #vim.fn.readfile(f) or 0
	local p = md({ "x" })
	local after = vim.fn.readfile(f)
	local logged = #after == before + 1 and after[#after]:find(vim.fs.basename(p), 1, true) ~= nil
	-- An external rewrite reloads the buffer (BufReadPost again) and must add nothing.
	vim.uv.sleep(1100)
	vim.fn.writefile({ "y" }, p)
	vim.cmd("checktime")
	wait(300, function() return vim.api.nvim_buf_get_lines(0, 0, 1, false)[1] == "y" end)
	local reloaded = vim.api.nvim_buf_get_lines(0, 0, 1, false)[1] == "y"
	local final = #vim.fn.readfile(f)
	-- /private holds more than temp files on a Mac: a system file there is an open like any other.
	local system = vim.uv.fs_stat("/private/etc/hosts") and "/private/etc/hosts" or "/etc/hosts"
	vim.cmd("silent view " .. system)
	local listed = #vim.fn.readfile(f) == final + 1
	return logged and reloaded and final == before + 1 and listed, string.format("%d -> %d after open, %d after reload (reloaded=%s), %s logged %s", before, #after, final, tostring(reloaded), system, tostring(listed))
end
-- :bunload closes a file without deleting its buffer; opening it again is an open (ISC-246).
C["unload-reopen"] = function()
	local f = vim.g.ulvim_open_history
	local p = md({ "1", "2", "3", "4", "5" })
	local opened, buf = #vim.fn.readfile(f), vim.api.nvim_get_current_buf()
	vim.api.nvim_win_set_cursor(0, { 4, 0 })
	vim.cmd("enew")
	vim.cmd("bunload " .. buf)
	wait(100)
	vim.cmd("silent edit " .. vim.fn.fnameescape(p))
	local more, line = #vim.fn.readfile(f) - opened, vim.api.nvim_win_get_cursor(0)[1]
	return more == 1 and line == 4, string.format("%d more history lines, cursor on line %d", more, line)
end
-- A .env buffer keeps no undo file and adds no open-history line, while a plain file in the
-- same folder does both, so the rule is about the name (ISC-171). The other secret names and
-- a file under the system temp dir must open with undofile off too.
C["secret-no-undo"] = function()
	local f = vim.g.ulvim_open_history
	local count = function() return vim.fn.filereadable(f) == 1 and #vim.fn.readfile(f) or 0 end
	local dir = fresh("secret")
	vim.fn.mkdir(dir, "p")
	local function open_edit_write(name)
		local p = dir .. "/" .. name
		vim.fn.writefile({ "KEY=one" }, p)
		local before = count()
		vim.cmd("silent edit! " .. vim.fn.fnameescape(p))
		local udf = vim.bo.undofile
		keys("Atwo<Esc>")
		vim.cmd("silent write")
		local undo = vim.fn.undofile(p)
		local r = { udf = udf, undo = vim.fn.filereadable(undo) == 1, logged = count() - before }
		vim.fn.delete(undo)
		return r
	end
	local secret, plain = open_edit_write(".env"), open_edit_write("notes.md")
	local bad = {}
	if secret.udf or secret.undo or secret.logged ~= 0 then table.insert(bad, ".env " .. vim.inspect(secret)) end
	if not (plain.udf and plain.undo and plain.logged == 1) then table.insert(bad, "control notes.md " .. vim.inspect(plain)) end
	local tmp = assert(vim.uv.fs_mkdtemp(vim.fs.joinpath(vim.uv.os_tmpdir(), "ulvim-probe-XXXXXX"))) -- ours alone (ISC-254)
	local tmpfile = tmp .. "/scratch.md"
	-- A link counts by every name it passes through: straight to a .env, and through one to a plain name.
	vim.fn.mkdir(dir .. "/sub", "p")
	vim.uv.fs_symlink("sub/.env", dir .. "/alias.txt")
	vim.fn.writefile({ "x" }, dir .. "/sub/vault")
	vim.uv.fs_symlink("vault", dir .. "/sub/.env.link")
	vim.uv.fs_symlink("sub/.env.link", dir .. "/hop.txt")
	for _, p in ipairs({ dir .. "/.env.local", dir .. "/server.pem", dir .. "/tls.key", dir .. "/id_ed25519", dir .. "/alias.txt", dir .. "/hop.txt", tmpfile }) do
		vim.fn.writefile({ "x" }, p)
		local before = count()
		vim.cmd("silent edit! " .. vim.fn.fnameescape(p))
		if vim.bo.undofile then table.insert(bad, vim.fs.basename(p) .. " undofile on") end
		if count() ~= before then table.insert(bad, vim.fs.basename(p) .. " logged") end
	end
	-- 40 links in a row, the most Linux follows, ending in a key. A Mac stops at 32 and reads nothing, so the event a
	-- read would fire is fired by hand: the rule goes by name either way.
	vim.fn.writefile({ "x" }, dir .. "/end.key")
	for i = 0, 39 do vim.uv.fs_symlink(i == 39 and "end.key" or ("n" .. (i + 1)), dir .. "/n" .. i) end
	-- A plain file reached through a link in the temp dir.
	vim.uv.fs_symlink(dir .. "/notes.md.plain", tmpfile .. ".link")
	vim.fn.writefile({ "x" }, dir .. "/notes.md.plain")
	-- The temp dir only on the way: a link through it to a plain file, and a folder reached the same way.
	vim.uv.fs_symlink(tmpfile .. ".mid", dir .. "/through.md")
	vim.uv.fs_symlink(dir .. "/through.plain", tmpfile .. ".mid")
	vim.fn.writefile({ "x" }, dir .. "/through.plain")
	vim.fn.mkdir(dir .. "/folder")
	vim.fn.writefile({ "x" }, dir .. "/folder/inside.md")
	vim.uv.fs_symlink(dir .. "/folder", tmpfile .. ".dir")
	vim.uv.fs_symlink(tmpfile .. ".dir", dir .. "/door")
	-- The temp dir spelled another way, where the disk takes it for the same folder.
	local shout = vim.fs.dirname(tmp) .. "/" .. vim.fs.basename(tmp):upper()
	if vim.uv.fs_stat(shout) then
		vim.uv.fs_symlink(vim.uv.fs_realpath(vim.fs.dirname(tmp)):upper() .. "/" .. vim.fs.basename(tmp) .. "/scratch.md.mid", dir .. "/shout.md")
		if require("ulvim.secret").kind(dir .. "/shout.md") ~= "temp" then table.insert(bad, "a temp dir in capitals stayed plain") end
	end
	-- A folder link named like a secret, crossed on the way to a plain file in a plain folder.
	vim.fn.writefile({ "x" }, dir .. "/folder/token")
	vim.uv.fs_symlink("folder", dir .. "/.env.d")
	vim.uv.fs_symlink(".env.d", dir .. "/gate")
	vim.uv.fs_symlink("gate/token", dir .. "/crossing.md")
	for _, p in ipairs({ dir .. "/n0", tmpfile .. ".link", dir .. "/through.md", dir .. "/door/inside.md", dir .. "/crossing.md" }) do
		local before = count()
		pcall(vim.cmd, "silent! edit! " .. vim.fn.fnameescape(p))
		vim.api.nvim_exec_autocmds("BufReadPre", { buffer = 0 })
		if vim.fs.basename(vim.api.nvim_buf_get_name(0)) ~= vim.fs.basename(p) then table.insert(bad, vim.fs.basename(p) .. " did not open") end
		if vim.bo.undofile then table.insert(bad, vim.fs.basename(p) .. " undofile on") end
		if count() ~= before then table.insert(bad, vim.fs.basename(p) .. " logged") end
	end
	-- A plain buffer that takes a new name through a folder link named like a secret: Neovim resolves the link in the
	-- buffer's full name, so what was typed counts too. By :file, by :saveas, by a relative path, and by the first :write.
	vim.uv.fs_symlink("folder", dir .. "/id_vault")
	local cwd = vim.fn.getcwd()
	for i, cmd in ipairs({ "file " .. dir .. "/id_vault/a.md", "saveas " .. dir .. "/id_vault/b.md", "file id_vault/c.md", "write " .. dir .. "/id_vault/d.md" }) do
		vim.cmd.cd(vim.fn.fnameescape(dir))
		if vim.startswith(cmd, "write") then vim.cmd("enew") else vim.cmd("silent edit! " .. vim.fn.fnameescape(dir .. "/notes.md")) end
		if vim.b.ulvim_secret or not vim.bo.undofile then table.insert(bad, "rename " .. i .. " did not start plain") end
		vim.cmd("silent " .. cmd)
		vim.cmd.cd(vim.fn.fnameescape(cwd)) -- Neovim works the short name out again here, from the resolved one
		if vim.bo.undofile or require("ulvim.secret").of(0) ~= "name" then table.insert(bad, cmd:match("^%a+") .. " " .. i .. " through a secret folder link stayed plain") end
	end
	-- The answer stays with the buffer: opened through a link to a .env, still secret once the link is gone.
	vim.cmd("silent edit! " .. vim.fn.fnameescape(dir .. "/alias.txt"))
	vim.fn.delete(dir .. "/alias.txt")
	vim.bo.undofile = true
	vim.api.nvim_exec_autocmds("BufWritePre", { buffer = 0 })
	if vim.bo.undofile then table.insert(bad, "undofile on after the link was gone") end
	vim.cmd("enew")
	for _, b in ipairs(vim.api.nvim_list_bufs()) do
		local n = vim.api.nvim_buf_get_name(b)
		if n ~= "" and (vim.startswith(n, dir) or n == tmpfile) then vim.cmd("silent bwipeout! " .. b) end
	end
	vim.fn.delete(tmp, "rf")
	return #bad == 0, #bad == 0 and ".env: undofile off, no undo file, 0 history lines; notes.md control kept both; .env.*, *.pem, *.key, id_*, links to a secret, 4 new names through one, a 40-link chain, temp dir and links in it or through it off, and off for good" or table.concat(bad, "; ")
end
local function external_change(trigger)
	local p = md({ "old" })
	vim.uv.sleep(1100)
	vim.fn.writefile({ "new" }, p)
	if trigger == "watch" then
		wait(1000, function() return lines()[1] == "new" end)
	else
		vim.api.nvim_exec_autocmds(trigger, {})
		-- checktime inside an autocmd reloads once the autocmd returns
		wait(500, function() return lines()[1] == "new" end)
	end
	return eq(lines()[1], "new", trigger)
end
C["checktime"] = function(ev) return external_change(ev) end
C["fs-watch"] = function()
	local t0 = vim.uv.hrtime()
	local ok, why = external_change("watch")
	return ok, why .. string.format(" in %d ms", (vim.uv.hrtime() - t0) / 1e6 - 1100)
end
-- After :saveas the watcher follows the buffer to its new file (ISC-230).
C["fs-watch-saveas"] = function()
	md({ "old" })
	local p = fresh("saveas") .. ".md"
	vim.cmd("silent saveas " .. vim.fn.fnameescape(p))
	wait(100) -- one turn of the event loop, which is when the new watcher starts listening
	vim.uv.sleep(1100)
	vim.fn.writefile({ "new" }, p)
	wait(1000, function() return lines()[1] == "new" end)
	return eq(lines()[1], "new", "buffer after a change to the saved-as file")
end
-- Every watcher handle and timer autocmds.lua makes is closed once it is replaced or its buffer goes (ISC-231).
C["fs-watch-handles"] = function()
	local made = {}
	for _, fn in ipairs({ "new_fs_event", "new_timer" }) do
		local orig = vim.uv[fn]
		vim.uv[fn] = function(...)
			local h = orig(...)
			if debug.getinfo(2, "S").source:find("ulvim/autocmds.lua", 1, true) then table.insert(made, h) end
			return h
		end
	end
	local function open() return #vim.tbl_filter(function(h) return not h:is_closing() end, made) end
	local p = md({ "0" })
	for i = 1, 4 do
		vim.fn.writefile({ ("change"):rep(i) }, p)
		wait(1500, function() return lines()[1] == ("change"):rep(i) end)
		if lines()[1] ~= ("change"):rep(i) then return false, "write " .. i .. " was not picked up" end
		wait(200) -- the watcher re-arms on the same tick as the reload
	end
	local busy, buf = open(), vim.api.nvim_get_current_buf()
	vim.cmd("enew")
	vim.cmd("bunload " .. buf)
	return busy == 2 and open() == 0, string.format("%d handles made, %d open after 4 writes, %d after unload", #made, busy, open())
end
-- Deleted while open, gone long enough for the watcher to notice, then put back (ISC-245).
C["fs-watch-recreate"] = function()
	local p = md({ "old" })
	wait(100)
	vim.fn.delete(p)
	wait(1500)
	vim.fn.writefile({ "new" }, p)
	wait(1000, function() return lines()[1] == "new" end)
	return eq(lines()[1], "new", "buffer after the file came back")
end
C["checktime-modified"] = function()
	local p = md({ "old" })
	keys("Amine<Esc>") -- unsaved edit
	vim.uv.sleep(1100)
	vim.fn.writefile({ "agent" }, p)
	vim.v.fcs_choice = ""
	pcall(vim.cmd, "checktime")
	return eq(lines()[1], "oldmine", "buffer keeps unsaved edits")
end

-- look ------------------------------------------------------------------------
-- ISC-218: an image source that is a URL never reaches a fetch; a local image still resolves to its file.
C["image-no-remote"] = function()
	local dir = fresh("images")
	vim.fn.mkdir(dir)
	local png = dir .. "/local.png"
	vim.fn.writefile({ "x" }, png)
	vim.cmd.edit(dir .. "/doc.md")
	local doc = require("snacks.image.doc")
	local remote = doc.resolve(0, "https://example.com/pixel.png")
	local here = doc.resolve(0, "local.png")
	local fetched = remote:find("^%w%w+://") ~= nil
	return not fetched and here == vim.uv.fs_realpath(png), "url -> " .. remote .. "; local -> " .. tostring(here)
end
C["colorscheme"] = function(want) return eq(vim.g.colors_name, want, "colorscheme") end
local function hl(name) return vim.api.nvim_get_hl(0, { name = name, link = false }) end
local function hex(n) return n and string.format("#%06x", n) or nil end
C["hl-nobg"] = function(name) return hl(name).bg == nil, name .. " bg=" .. tostring(hex(hl(name).bg)) end
C["hl-bg"] = function(names, want)
	for n in names:gmatch("[^,]+") do
		if hex(hl(n).bg) ~= want then return false, n .. " bg=" .. tostring(hex(hl(n).bg)) end
	end
	return true, names
end
-- Hue in degrees and saturation of an integer RGB color.
local function hsv(n)
	local r, g, b = bit.rshift(n, 16) / 255, bit.band(bit.rshift(n, 8), 255) / 255, bit.band(n, 255) / 255
	local mx, mn = math.max(r, g, b), math.min(r, g, b)
	local d = mx - mn
	if d == 0 then return 0, 0, mx end
	local h
	if mx == r then h = ((g - b) / d) % 6 elseif mx == g then h = (b - r) / d + 2 else h = (r - g) / d + 4 end
	return h * 60, d / mx, mx
end
C["blue-only"] = function()
	-- ISC-179: blues (hue 175..245), near-greys, the amber accent band, and red only where it means an error or a deletion.
	local bad = {}
	for name, h in pairs(vim.api.nvim_get_hl(0, {})) do
		if not h.link then
			for _, k in ipairs({ "fg", "bg", "sp" }) do
				if h[k] then
					local hue, sat, val = hsv(h[k])
					local grey = sat < 0.2 or val < 0.2
					local blue = hue >= 175 and hue <= 245
					local amber = hue >= 25 and hue <= 50
					local n = name:lower()
					-- Dim red tints (diff and error backgrounds) drift toward 260..340, so the band is wide; the name gates it.
					local red = (hue < 20 or hue > 260) and (n:match("err") or n:match("delet") or n:match("remov") or n:match("bad") or n:match("fixme") or n:match("unresolved") or n:match("^diffold"))
					if name:match("^RedrawDebug") then red = true end -- Neovim redraw-debug groups, never drawn in use
					if not (grey or blue or amber or red) then bad[#bad+1] = name .. "." .. k .. "=" .. hex(h[k]) end
				end
			end
		end
	end
	table.sort(bad)
	return #bad == 0, #bad == 0 and "none" or (#bad .. ": " .. table.concat(bad, ", ", 1, math.min(#bad, 40)))
end
-- Search on the look's deep fill, the current match on its accent (ISC-71).
C["search-accent"] = function()
	local t = require("ulvim.colors").themes[require("ulvim.colors").current]
	local ok1, d1 = C["hl-bg"]("Search", t.fill)
	local ok2, d2 = C["hl-bg"]("IncSearch,CurSearch", t.accent)
	return ok1 and ok2, d1 .. "; " .. d2
end
-- themes (ISC-182..188) ---------------------------------------------------------------
local function ucolors() return require("ulvim.colors") end
C["theme-default"] = function()
	local U = ucolors()
	local r = { U.resolve(nil, nil), U.resolve("nope", nil), U.resolve(nil, "nope"), U.resolve(nil, "neon"), U.resolve("abyss", "neon") }
	local want = { "storm", "storm", "storm", "neon", "abyss" }
	return vim.deep_equal(r, want), "resolve -> " .. table.concat(r, ",")
end
C["theme-all"] = function()
	local U, bad = ucolors(), {}
	for _, n in ipairs(U.order) do
		local ok = pcall(U.apply, n)
		local blue = require("tokyonight.colors").setup().blue
		local la = hex(hl("lualine_a_normal").bg)
		if not ok or vim.g.colors_name ~= "tokyonight-" .. n or la ~= blue or hex(hl("FloatBorder").fg) ~= U.themes[n].accent then
			bad[#bad + 1] = n .. "(" .. tostring(vim.g.colors_name) .. " lualine=" .. tostring(la) .. ")"
		end
	end
	return #U.order == 5 and #bad == 0, #bad == 0 and table.concat(U.order, ",") or table.concat(bad, ", ")
end
C["theme-persist"] = function()
	local U, yours = ucolors(), vim.fn.stdpath("state") .. "/ulvim-theme"
	local before = vim.fn.getftime(yours)
	vim.cmd("UlTheme abyss")
	local wrote = vim.fn.readfile(U.state_file)[1]
	local next_start = U.resolve(nil, wrote)
	local env_wins = U.resolve("neon", wrote)
	return before == vim.fn.getftime(yours) and wrote == "abyss" and U.current == "abyss" and next_start == "abyss" and env_wins == "neon",
		string.format("saved=%s current=%s next=%s env=%s", tostring(wrote), U.current, next_start, env_wins)
end
-- Enter with nothing in the list chooses nothing: the starting look comes back and none is saved.
C["theme-no-match"] = function()
	local U = ucolors()
	local saved = vim.uv.fs_stat(U.state_file) and vim.fn.readfile(U.state_file)[1] or nil
	U.apply("storm")
	U.pick()
	wait(1500, function() return #Snacks.picker.get() > 0 end)
	local p = Snacks.picker.get()[1]
	p:action("list_down")
	wait(800, function() return U.current ~= "storm" end)
	local previewed = U.current
	p.input:set("zzzz")
	p:find()
	wait(1500, function() return #p:items() == 0 end)
	local empty = #p:items() == 0
	p:action("confirm")
	wait(800, function() return U.current == "storm" end)
	local now = vim.uv.fs_stat(U.state_file) and vim.fn.readfile(U.state_file)[1] or nil
	return previewed ~= "storm" and empty and U.current == "storm" and now == saved, ("previewed=%s empty=%s after-enter=%s"):format(previewed, tostring(empty), U.current)
end
C["theme-unknown"] = function()
	local U = ucolors()
	U.apply("twilight")
	local before = hex(hl("@keyword").fg)
	local ok = U.apply("plaid")
	return ok == false and U.current == "twilight" and hex(hl("@keyword").fg) == before, "current=" .. U.current
end
C["theme-preview"] = function()
	local U = ucolors()
	U.apply("storm")
	keys("<leader>uC")
	wait(1500, function() return #Snacks.picker.get() > 0 end)
	local p = Snacks.picker.get()[1]
	if not p then return false, "no picker" end
	p:action("list_down")
	wait(800, function() return U.current ~= "storm" end)
	local previewed = U.current
	p:close()
	wait(800, function() return U.current == "storm" end)
	return previewed == "twilight" and U.current == "storm" and vim.g.colors_name == "tokyonight-storm",
		"previewed=" .. tostring(previewed) .. " after-esc=" .. U.current
end
C["no-jk-prefix"] = function()
	local bad = {}
	for _, m in ipairs(vim.api.nvim_get_keymap("n")) do
		local c = m.lhs:sub(1, 1)
		if (c == "j" or c == "k") and #m.lhs > 1 then bad[#bad + 1] = m.lhs end
	end
	return #bad == 0, #bad == 0 and "none" or table.concat(bad, ", ")
end
C["stale-node-text"] = function()
	local lines = {}
	for i = 1, 20 do lines[i] = "line " .. i .. " with a [link](x) and **bold**" end
	md(lines)
	local tree = vim.treesitter.get_parser(0, "markdown"):parse()[1]
	local node = tree:root():named_descendant_for_range(18, 0, 18, 4)
	if not node then return false, "no node on line 19" end
	vim.api.nvim_buf_set_lines(0, 3, -1, false, {}) -- the node now points past the end of the buffer
	local ok, text = pcall(vim.treesitter.get_node_text, node, 0)
	local ok2, err2 = pcall(vim.treesitter.get_node_text, nil, 0) -- a different error must still raise
	return ok and text == "" and not ok2, string.format("stale: ok=%s text=%q; bad call raised=%s", tostring(ok), tostring(text), tostring(not ok2))
end
C["hl-fg"] = function(names, want)
	for n in names:gmatch("[^,]+") do
		if hex(hl(n).fg) ~= want then return false, n .. " fg=" .. tostring(hex(hl(n).fg)) end
	end
	return true, names
end
C["dashboard"] = function(what)
	vim.cmd("enew")
	Snacks.dashboard.open()
	wait(300)
	local text = table.concat(lines(), "\n")
	if what == "art" then return text:find("Text is life", 1, true) ~= nil, "art" end
	return text:find("ULVim", 1, true) ~= nil, "brand"
end
C["statusline-words"] = function()
	md({ "one two three" })
	require("lualine").refresh({ force = true, place = { "statusline" } })
	local rendered = vim.api.nvim_eval_statusline(vim.o.statusline, { maxwidth = 200 }).str
	return rendered:find("3 words", 1, true) ~= nil, rendered
end
C["lualine"] = function() return vim.o.statusline:find("lualine", 1, true) ~= nil, vim.o.statusline:sub(1, 60) end
C["tabline-buffers"] = function()
	md({ "a" }, "alpha")
	md({ "b" }, "beta")
	local t = vim.api.nvim_eval_statusline(vim.o.tabline, { use_tabline = true }).str
	return t:find("alpha", 1, true) ~= nil and t:find("beta", 1, true) ~= nil, t
end
C["ui2-enabled"] = function()
	local ok, ui2 = pcall(require, "vim._core.ui2")
	return ok and ui2 and (ui2.enabled or (vim.g.ui2_enabled ~= false)) and vim.o.cmdheight == (vim.env.TERM_PROGRAM == "rex" and 1 or 0), "cmdheight=" .. vim.o.cmdheight
end

-- discovery ----------------------------------------------------------------------
C["line-numbers-toggle"] = function()
	md({ "hello" })
	local before = vim.wo.number
	keys("<leader>ln")
	wait(500, function() return vim.wo.number ~= before end)
	local on = vim.wo.number
	keys("<leader>ln")
	wait(500, function() return vim.wo.number == before end)
	local ok = before == false and on == true and vim.wo.number == false and vim.wo.relativenumber == false
	return ok, string.format("before=%s on=%s after=%s relative=%s", tostring(before), tostring(on), tostring(vim.wo.number), tostring(vim.wo.relativenumber))
end
C["relative-numbers-toggle"] = function()
	md({ "hello" })
	local start = vim.wo.relativenumber
	vim.wo.number = false -- numbers off first: turning relative on must bring them back
	keys("<leader>lr")
	wait(500, function() return vim.wo.relativenumber end)
	local on_rel, on_num = vim.wo.relativenumber, vim.wo.number
	keys("<leader>lr")
	wait(500, function() return not vim.wo.relativenumber end)
	local ok = start == false and on_rel and on_num and vim.wo.relativenumber == false
	return ok, string.format("start=%s on=%s/%s after=%s", tostring(start), tostring(on_rel), tostring(on_num), tostring(vim.wo.relativenumber))
end
-- A trailing space draws blank (ISC-224): 'list' stays on for tabs, but listchars has no trail entry.
C["no-trail-dash"] = function()
	md({ "hello   " })
	return vim.wo.list and not vim.wo.listchars:find("trail", 1, true), "list=" .. tostring(vim.wo.list) .. " listchars=" .. vim.wo.listchars
end
-- The cursor shows the mode (ISC-222): read the shape each mode gets from 'guicursor', last entry winning.
C["cursor-shapes"] = function()
	md({ "hello" })
	local shape = {}
	for part in vim.o.guicursor:gmatch("[^,]+") do
		local modes, attrs = part:match("^([^:]+):(.*)$")
		local s = attrs and (attrs:match("block") or attrs:match("ver%d+") or attrs:match("hor%d+"))
		if s then for m in modes:gmatch("[^-]+") do shape[m] = (s:gsub("%d+", "")) end end
	end
	local want = { n = "block", v = "block", i = "ver", ci = "ver", r = "hor", cr = "hor" }
	for m, w in pairs(want) do
		local got = shape[m] or shape.a
		if got ~= w then return false, string.format("%s: got %s, want %s (guicursor=%s)", m, tostring(got), w, vim.o.guicursor) end
	end
	return true, vim.o.guicursor
end
C["leader-popup"] = function() return MiniClue ~= nil and #MiniClue.config.triggers > 0, "mini.clue triggers" end
C["leader-groups"] = function()
	local named = {}
	for _, c in ipairs(MiniClue.config.clues) do
		if type(c) == "table" and c.keys and c.desc then named[c.mode .. c.keys] = c.desc end
	end
	for _, m in ipairs(vim.api.nvim_get_keymap("n")) do
		local lhs = m.lhs:gsub(" ", "<Leader>")
		local prefix = lhs:match("^(<Leader>.)") -- <Leader>x
		if prefix and #lhs > #prefix and not named["n" .. prefix] then return false, "no group name for " .. prefix end
	end
	return true, "all leader groups named"
end
C["no-dup-lhs"] = function()
	local seen, dups = {}, {}
	local orig = vim.keymap.set
	vim.keymap.set = function(modes, lhs, ...)
		for _, m in ipairs(type(modes) == "table" and modes or { modes }) do
			local k = m .. ":" .. vim.keycode(lhs)
			if seen[k] then table.insert(dups, k) end
			seen[k] = true
		end
		return orig(modes, lhs, ...)
	end
	package.loaded["ulvim.keymaps"] = nil
	require("ulvim.keymaps")
	vim.keymap.set = orig
	return #dups == 0, #dups == 0 and "none" or table.concat(dups, ", ")
end
C["no-dead-leader"] = function()
	for _, m in ipairs(vim.api.nvim_get_keymap("n")) do
		local rhs = m.rhs or ""
		if rhs:match("%[s") or rhs:match("%]s") or rhs:match("z=") then return false, m.lhs .. " -> " .. rhs end
	end
	return true, "none"
end
C["prefix-isolated"] = function(mode, lhs)
	local target = vim.keycode(lhs)
	for _, m in ipairs(vim.api.nvim_get_keymap(mode)) do
		local k = vim.keycode(m.lhs)
		if k ~= target and vim.startswith(k, target) then return false, m.lhs end
	end
	return true, "isolated"
end
C["leader-b-enter"] = function()
	md({ "hello world" })
	keys("w")
	-- mini.clue holds <leader>b open as a group; Enter runs the exact <leader>b map.
	-- The popup path itself is proven in a real terminal; here the
	-- leader must be a mini.clue trigger, so <leader>b never fires on a timeout.
	wait(1000, function() return (vim.fn.maparg(vim.g.mapleader, "n", false, true).desc or ""):find("Query keys after", 1, true) ~= nil end)
	local trig = vim.fn.maparg(vim.g.mapleader, "n", false, true)
	if not (trig.desc or ""):find("Query keys after", 1, true) then return false, "leader is not a mini.clue trigger: " .. vim.inspect(trig.desc) end
	keys("<leader>b<CR>")
	wait(500, function() return vim.api.nvim_get_current_line():find("%*%*") ~= nil end)
	return eq(vim.api.nvim_get_current_line(), "hello **world**", "line")
end
C["cmd-keys"] = function(mode)
	local names = { ["\\"] = "Bslash", ["|"] = "Bar", ["<"] = "lt", [" "] = "Space" }
	local bad = {}
	for code = 32, 126 do -- every printable key, as a terminal can send it
		local ch = string.char(code)
		local lhs = "<D-" .. (names[ch] or ch) .. ">"
		if vim.fn.maparg(lhs, mode) == "" then table.insert(bad, lhs) end
	end
	return #bad == 0, #bad == 0 and "all mapped" or "unmapped in " .. mode .. ": " .. table.concat(bad, " ")
end
C["shortmess-safe"] = function()
	-- Flags that would hide errors or warnings: none exist in shortmess today; guard F (file info) and W (written) are cosmetic.
	return not vim.o.shortmess:find("[eE]"), "shortmess=" .. vim.o.shortmess
end
C["notify-error-visible"] = function()
	local seen = false
	local orig = vim.api.nvim_echo
	vim.api.nvim_echo = function(chunks, history, opts)
		for _, c in ipairs(chunks) do if tostring(c[1]):find("probe%-error") then seen = true end end
		return orig(chunks, history, opts)
	end
	vim.notify("probe-error", vim.log.levels.ERROR)
	vim.api.nvim_echo = orig
	-- With the snacks notifier on, the error is a toast instead of an echo.
	if not seen and rawget(_G, "Snacks") and Snacks.notifier then
		for _, n in ipairs(Snacks.notifier.get_history()) do
			if n.msg == "probe-error" and tostring(n.level):lower():find("error") then seen = true end
		end
	end
	return seen, "vim.notify(ERROR) reached nvim_echo or a notifier toast"
end
C["notifier-on"] = function()
	vim.notify("probe-toast")
	local hit = false
	if rawget(_G, "Snacks") and Snacks.notifier then
		for _, n in ipairs(Snacks.notifier.get_history()) do if n.msg == "probe-toast" then hit = true end end
	end
	return hit, "vim.notify reached the snacks notifier: " .. tostring(hit)
end

-- toggles and agents ------------------------------------------------------------------
C["render-toggle"] = function()
	md({ "# Title" })
	local st = require("render-markdown.state")
	local before = st.enabled
	require("render-markdown").toggle()
	local after = st.enabled
	return before == false and after == true, tostring(before) .. " -> " .. tostring(after)
end
C["focus-toggle"] = function()
	md({ "x" })
	vim.o.columns = 220 -- headless defaults to 80, narrower than the focus width
	local wins = #vim.api.nvim_tabpage_list_wins(0)
	keys("<leader>uz")
	wait(800, function() return #vim.api.nvim_tabpage_list_wins(0) > wins end) -- it opens its side windows on the next tick
	local now = #vim.api.nvim_tabpage_list_wins(0)
	vim.cmd("NoNeckPain")
	return now > wins, wins .. " -> " .. now .. " windows"
end
C["undotree"] = function()
	md({ "x" })
	keys("<leader>uu")
	wait(500)
	for _, w in ipairs(vim.api.nvim_tabpage_list_wins(0)) do
		if vim.bo[vim.api.nvim_win_get_buf(w)].filetype == "nvim-undotree" then return true, "undotree window" end
	end
	return false, "no undotree window"
end
C["md-outline"] = function()
	md({ "# One", "text", "## Two" })
	keys("gO")
	wait(300)
	local list = vim.fn.getloclist(0)
	return #list >= 2, #list .. " headings in loclist"
end
C["copy-location"] = function()
	local p = md({ "a", "b" })
	vim.api.nvim_win_set_cursor(0, { 2, 0 })
	keys("<leader>yf")
	return eq(vim.fn.getreg("+"), p .. ":2", "+ register")
end

-- Stand-ins for programs, as shell scripts first on PATH, with a display set so Linux asks xclip.
local function programs(scripts)
	local bin = fresh("bin")
	vim.fn.mkdir(bin)
	scripts.xclip = scripts.pngpaste
	for name, body in pairs(scripts) do
		vim.fn.writefile({ "#!/bin/sh", body }, bin .. "/" .. name)
		vim.uv.fs_chmod(bin .. "/" .. name, 493)
	end
	vim.env.PATH = bin .. ":" .. vim.env.PATH
	vim.env.WAYLAND_DISPLAY, vim.env.DISPLAY = nil, ":0"
	return bin
end
local COUNTED = [[n=$(($(cat "$0.n" 2>/dev/null || echo 0) + 1)); echo $n > "$0.n"; echo "image $n"]]
local function doc() -- a note in a folder of its own, beside an assets folder
	local dir = fresh("note")
	vim.fn.mkdir(dir .. "/assets", "p")
	vim.cmd("silent edit " .. vim.fn.fnameescape(dir .. "/doc.md"))
	return dir
end
local function held(dir) -- what each file in a folder holds
	local out = {}
	for _, name in ipairs(vim.fn.readdir(dir)) do
		local kind = vim.uv.fs_lstat(dir .. "/" .. name).type
		out[name] = kind == "file" and table.concat(vim.fn.readfile(dir .. "/" .. name), "\n") or kind
	end
	return out
end
-- Pasted images never replace a file, whoever made it and whenever, and a paste that fails says so once and leaves
-- everything as it was (ISC-238). Only the clipboard program is stood in for.
C["image-paste-unique"] = function()
	require("ulvim.images").setup() -- with nothing to change, as the upgrade note says
	local bad, dir, kept, config = {}, doc(), {}, require("ulvim.images").config
	local ext, convert = config.ext, config.convert -- a layer of your own can change both; magick passes the image on
	programs({ pngpaste = COUNTED, magick = "cat" })
	for _ = 1, 3 do vim.cmd("PasteImage") end
	local text = table.concat(lines(), "\n")
	for name, holds in pairs(held(dir .. "/assets")) do
		kept[holds] = true
		if not name:match("^%d%d%d%d%d%d%-%d%d%d%d%d%d[-%d]*%." .. ext .. "$") or not text:find("![Image](assets/" .. name .. ")", 1, true) then table.insert(bad, name .. " is not named or linked as it should be") end
	end
	if vim.tbl_count(kept) ~= 3 then table.insert(bad, vim.tbl_count(kept) .. " of 3 images kept") end

	-- Each case runs in a folder holding a file named 1, the id a shown message can give back.
	local notify, put, set = vim.notify, vim.api.nvim_put, vim.api.nvim_buf_set_lines
	local function fail() error("Vim:E21: Cannot make changes, 'modifiable' is off") end
	local cases = {
		["no image"] = { tool = "exit 1" },
		["no clipboard program"] = { path = "/nonexistent" },
		["a folder that cannot be written"] = { mode = 365 }, -- 0555
		["a buffer that cannot be edited"] = { locked = true },
		["a link that cannot go in"] = { stuck = true },
		["a conversion that fails"] = { convert = { "false" } },
		["a conversion that gives nothing"] = { convert = { "true" } },
	}
	for label, c in pairs(cases) do
		local at, path = doc(), vim.env.PATH
		vim.fn.writefile({ "theirs" }, at .. "/assets/old.png")
		vim.fn.writefile({ "mine" }, at .. "/1")
		vim.cmd.cd(vim.fn.fnameescape(at))
		clip = { { "some words" }, "v" }
		programs({ pngpaste = c.tool or COUNTED, magick = "cat" })
		if c.path then vim.env.PATH = c.path end
		if c.mode then vim.uv.fs_chmod(at .. "/assets", c.mode) end
		if c.locked then vim.bo.modifiable = false end
		if c.stuck then vim.api.nvim_put, vim.api.nvim_buf_set_lines = fail, fail end
		if c.convert then require("ulvim.images").setup({ convert = c.convert }) end
		local said = 0
		vim.notify = function() said = said + 1 return 1 end
		pcall(vim.cmd, "PasteImage")
		vim.notify, vim.api.nvim_put, vim.api.nvim_buf_set_lines, vim.env.PATH = notify, put, set, path
		require("ulvim.images").config.convert = convert
		vim.uv.fs_chmod(at .. "/assets", 493)
		local left = { held(at)["1"], held(at .. "/assets"), lines() }
		if said ~= 1 or not vim.deep_equal(left, { "mine", { ["old.png"] = "theirs" }, { "" } }) then table.insert(bad, ("%s: %d messages, left %s"):format(label, said, vim.inspect(left, { newline = "", indent = "" }))) end
		vim.cmd("silent bwipeout!")
	end

	-- The name is taken by a file, by a link to nothing, and by a file that appears while the paste is under way.
	local at = doc()
	vim.fn.writefile({ "first" }, at .. "/assets/same." .. ext)
	vim.uv.fs_symlink(at .. "/nowhere", at .. "/assets/same-2." .. ext)
	require("ulvim.images").setup({ name = function()
		vim.fn.writefile({ "late" }, at .. "/assets/same-3." .. ext)
		return "same.png"
	end })
	local ok, got = require("ulvim.images").paste(), held(at .. "/assets")
	if not ok or got["same." .. ext] ~= "first" or got["same-2." .. ext] ~= "link" or got["same-3." .. ext] ~= "late" or not (got["same-4." .. ext] or ""):find("^image") or vim.uv.fs_stat(at .. "/nowhere") then table.insert(bad, "a taken name: " .. vim.inspect(got)) end
	return #bad == 0, #bad == 0 and ("3 pastes, 3 files, each linked; 3 taken names kept; %d failures said once, nothing left or changed"):format(vim.tbl_count(cases)) or table.concat(bad, "; ")
end
-- Names and text from outside never reach a shell, and no pasted link is asked for over the network (ISC-253).
C["paste-no-shell"] = function()
	local bin = programs({ pngpaste = COUNTED, pass = "cat", curl = 'touch "$(dirname "$0")/ran-curl"' })
	local dir = fresh("a`touch ran1`$HOME'\"b")
	vim.fn.mkdir(dir .. "/assets", "p")
	vim.cmd.cd(vim.fn.fnameescape(bin)) -- a command that does run leaves its file here
	vim.cmd("silent edit " .. vim.fn.fnameescape(dir .. "/doc.md"))
	local images = require("ulvim.images")
	images.setup({ convert = { "pass" }, name = function() return "price$5`touch ran2`/$(touch ran3) %d" end })
	local ok = images.paste()
	programs({ pngpaste = "exit 1" })
	local links = {
		["https://example.com/a';touch ran4;'.png"] = "https://example.com/a';touch%20ran4;'.png",
		["https://example.com/x.PNG?w=1&n=`touch ran5`"] = "https://example.com/x.PNG?w=1&n=`touch%20ran5`",
		[dir .. "/$(touch ran6) it's.png"] = "$(touch%20ran6)%20it's.png",
		["'" .. vim.fs.dirname(dir) .. "/up.jpg'"] = "../up.jpg",
	}
	for text in pairs(links) do
		clip = { { text }, "v" }
		ok = images.paste() and ok
	end
	local notify = vim.notify
	vim.notify = function() end
	for _, text in ipairs({ "https://example.com/page", "words.png", "/a/b.png\nsecond line" }) do -- nothing to link
		clip = { vim.split(text, "\n"), "v" }
		ok = images.paste() == false and ok
	end
	vim.notify = notify
	local text, missing = table.concat(lines(), "\n"), {}
	for _, link in pairs(links) do if not text:find("![Image](" .. link .. ")", 1, true) then table.insert(missing, link) end end
	local name = "price$5`touch ran2`-$(touch ran3) %d." .. images.config.ext
	local whole = vim.deep_equal(held(dir .. "/assets"), { [name] = "image 1" }) and text:find("(assets/" .. name:gsub(" ", "%%20") .. ")", 1, true) ~= nil
	local ran = vim.fn.glob(bin .. "/ran*", false, true)
	return ok and whole and #missing == 0 and #ran == 0 and #lines() == 6, ("image whole and linked %s; %d of 4 links as they were; %d commands run%s"):format(tostring(whole), 4 - #missing, #ran, #missing + #ran > 0 and ": " .. table.concat(vim.list_extend(missing, ran), ", ") or "")
end
-- Pasted text goes into the buffer whole and is kept nowhere else (ISC-257): once the buffer is gone, nothing Neovim's
-- Lua can reach still holds it, no message does, and no register.
C["paste-private"] = function()
	local value, bad = "private-" .. vim.fn.rand(), {}
	local link = "https://example.org/" .. value .. ".png"
	local cases = {
		["one line"] = { { value }, value },
		["an image link"] = { { link }, link },
		["an image link and a line"] = { { link, "caption " .. value }, link .. "\ncaption " .. value },
		["in pieces"] = { { link }, link .. " and more", more = { " and more" } },
		["insert mode"] = { { link, value }, link .. "\n" .. value, insert = true },
	}
	for label, c in pairs(cases) do
		md()
		if c.insert then vim.cmd("startinsert") end
		vim.paste(c[1], c.more and 1 or -1)
		if c.more then vim.paste(c.more, 3) end
		vim.cmd("stopinsert")
		local got = vim.trim(table.concat(lines(), "\n"))
		if got ~= c[2] then table.insert(bad, label .. " became " .. vim.inspect((got:gsub(vim.pesc(value), "<value>")))) end
		vim.cmd("silent bwipeout!")
	end
	local seen, where, queue = {}, {}, { { debug.getregistry(), "" } }
	while #queue > 0 do
		local v, at = unpack(table.remove(queue))
		local kind = type(v)
		if kind == "string" and v:find(value, 1, true) then table.insert(where, at) end
		if (kind == "table" or kind == "function") and not seen[v] then
			seen[v] = true
			if kind == "table" then
				for k, x in next, v do
					table.insert(queue, { k, at .. " key" })
					table.insert(queue, { x, at .. "." .. (type(k) == "string" and k or "?") })
				end
			else
				for i = 1, 255 do
					local name, x = debug.getupvalue(v, i)
					if not name then break end
					table.insert(queue, { x, at .. "^" .. name })
				end
			end
		end
	end
	if vim.fn.execute("messages"):find(value, 1, true) then table.insert(where, ":messages") end
	for reg in ('"0123456789-/:.*+abz'):gmatch(".") do if vim.fn.getreg(reg):find(value, 1, true) then table.insert(where, "register " .. reg) end end
	if #where > 0 then table.insert(bad, ("%d places still hold the text, %s among them"):format(#where, where[1]:gsub(vim.pesc(value), "<value>"))) end
	return #bad == 0, #bad == 0 and vim.tbl_count(cases) .. " of 5 pastes whole, 0 places hold the text afterwards" or table.concat(bad, "; ")
end
-- A parser whose file is gone is asked for again though its queries are still there, and with force,
-- since the installer skips a language that has either (ISC-250). Nothing is built here.
C["parser-repair"] = function()
	local ts, config = require("nvim-treesitter"), require("nvim-treesitter.config")
	local dir = fresh("ts")
	vim.fn.mkdir(dir .. "/queries/lua", "p")
	vim.fn.mkdir(dir .. "/parser", "p")
	config.get_install_dir = function(kind) return dir .. "/" .. kind end
	local asked, opts = {}, {}
	ts.install = function(list, o) asked, opts = list, o or {} return {} end
	package.loaded["ulvim.plugins.syntax"] = nil
	require("ulvim.plugins.syntax")
	return vim.list_contains(asked, "lua") and opts.force == true, ("%d asked for, lua among them %s, force %s"):format(#asked, tostring(vim.list_contains(asked, "lua")), tostring(opts.force))
end

-- pickers ---------------------------------------------------------------------------
local function picker_open(fn)
	fn()
	wait(1500, function() return #Snacks.picker.get() > 0 end)
	local p = Snacks.picker.get()[1]
	return p
end
C["picker-key"] = function(lhs, kind)
	local p = picker_open(function() keys(lhs) end)
	if not p then return false, "no picker" end
	local title = p.title or ""
	p:close()
	-- An optional title argument names the picker; underscores stand for spaces.
	if kind then return title == kind:gsub("_", " "), title end
	return title == "Files", title
end
C["ulfind"] = function(what)
	local quit = false
	vim.api.nvim_create_autocmd("QuitPre", { callback = function() quit = true end }) -- an error here would skip the cleanup at exit
	vim.cmd("enew")
	if what == "cancel-unsaved" then
		-- Unsaved text in the unnamed buffer itself, then in another window while the current buffer is empty.
		-- The quit is caught before it runs: a real one would end this probe with exit 0, a false pass.
		local bad, orig_cmd = {}, vim.cmd
		vim.cmd = setmetatable({}, { __index = orig_cmd, __call = function(_, c)
			if type(c) == "string" and c:match("^qa") then quit = true return end
			return orig_cmd(c)
		end })
		for _, where in ipairs({ "current", "other" }) do
			vim.cmd("enew!")
			vim.api.nvim_buf_set_lines(0, 0, -1, false, { "draft" })
			local buf = vim.api.nvim_get_current_buf()
			if where == "other" then vim.cmd("new") end
			local p = picker_open(function() vim.cmd("UlFind") end)
			if not p then return false, "no picker" end
			wait(1500, function() return not p:is_active() end) -- closed once it has settled, as a person would
			pcall(function() p:close() end)
			wait(500, function() return quit end)
			local kept = vim.api.nvim_buf_is_valid(buf) and vim.api.nvim_buf_get_lines(buf, 0, 1, false)[1] == "draft"
			if quit or not kept then table.insert(bad, where .. ": quit=" .. tostring(quit) .. " kept=" .. tostring(kept)) end
			quit = false
		end
		vim.cmd = orig_cmd
		return #bad == 0, #bad == 0 and "nvim stayed, text kept, in the current and in another window" or table.concat(bad, "; ")
	end
	local p = picker_open(function() vim.cmd("UlFind") end)
	if what == "open" then
		local ok = p ~= nil and p.title == "Files"
		if p then p:close() end
		return ok, p and p.title or "no picker"
	end
	wait(1500, function() return p and not p:is_active() end) -- closed once it has settled, as a person would
	if p then pcall(function() p:close() end) end
	wait(500, function() return quit end)
	return quit, "quit=" .. tostring(quit)
end
C["oil"] = function(what)
	md({ "x" })
	if what == "window" then
		keys("<leader>fT")
		wait(500, function() return vim.bo.filetype == "oil" end)
		return vim.bo.filetype == "oil" and vim.api.nvim_win_get_config(0).relative == "", vim.bo.filetype
	end
	keys("<leader>ft")
	wait(800, function() return vim.bo.filetype == "oil" end)
	local cfg = vim.api.nvim_win_get_config(0)
	if what == "float" then return vim.bo.filetype == "oil" and cfg.relative ~= "", vim.bo.filetype .. " relative=" .. cfg.relative end
	return vim.wo.winhighlight:find("FloatBorder:OilFloatBorder", 1, true) ~= nil and hex(hl("OilFloatBorder").fg) == require("ulvim.colors").themes[require("ulvim.colors").current].accent, vim.wo.winhighlight
end

-- Your own probes, if tests/probe_user.lua exists: it returns a function that adds checks to C.
local user_probes = vim.fn.stdpath("config") .. "/tests/probe_user.lua"
if vim.uv.fs_stat(user_probes) then
	dofile(user_probes)(C, { dir = tmpdir, doc = doc, held = held, programs = programs, md = md, keys = keys, wait = wait, eq = eq, lines = lines, picker_open = picker_open })
end

-- runner ----------------------------------------------------------------------------
local function run(name, args)
	local f = C[name]
	if not f then return false, "unknown check " .. name end
	local ok, pass, detail = pcall(f, unpack(args))
	if not ok then return false, "error: " .. tostring(pass) end
	return pass, detail
end

local args = vim.split(vim.env.PROBE or "", " ", { trimempty = true })
local name = args[1] or "(none)"
local pass, detail = run(name, vim.list_slice(args, 2))
io.stdout:write((pass and "PASS " or "FAIL ") .. table.concat(args, " ") .. " — " .. tostring(detail) .. "\n")
vim.api.nvim_clear_autocmds({ event = "QuitPre" }) -- a check that catches :quit must not catch this one, or the cleanup above never runs
vim.cmd(pass and "qa!" or "cq!")
