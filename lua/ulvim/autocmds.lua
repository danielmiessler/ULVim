-- Autocmds: living next to agents, reopening where you left off, the yank flash, and
-- the plain-text open history.
local group = vim.api.nvim_create_augroup("ulvim", { clear = true })
local au = function(ev, opts) vim.api.nvim_create_autocmd(ev, vim.tbl_extend("force", { group = group }, opts)) end

-- Spell stays off everywhere; Neovim's default is off and nothing here turns it on.

-- Blue flash on yank (the color lives in colors.lua).
au("TextYankPost", { callback = function() vim.hl.on_yank({ higroup = "YankHighlight", timeout = 200 }) end })

-- Reopen a file on the line it was last left (ISC-43).
au("BufReadPost", {
	callback = function(ev)
		local ft = vim.bo[ev.buf].filetype
		if ft == "gitcommit" or vim.b[ev.buf].ulvim_last_loc then return end
		vim.b[ev.buf].ulvim_last_loc = true
		local mark = vim.api.nvim_buf_get_mark(ev.buf, '"')
		if mark[1] > 0 and mark[1] <= vim.api.nvim_buf_line_count(ev.buf) then pcall(vim.api.nvim_win_set_cursor, 0, mark) end
	end,
})

-- Remember the version of the file each buffer last read or wrote, so auto-save can refuse to
-- write over one another program saved (ISC-90). Taken just before a read, reloads included, so a
-- change during the read counts as one after it, and after a write by the bytes Neovim wrote, so one
-- that lands right behind it does not pass for ours. A change that was not reloaded (unsaved edits) and
-- a copy written elsewhere (:write other.md) must not refresh it.
local version = require("ulvim.disk")
au({ "BufReadPre", "BufNewFile", "BufWritePost" }, {
	callback = function(ev)
		local name = vim.api.nvim_buf_get_name(ev.buf)
		if ev.event == "BufWritePost" and ev.match ~= name then return end
		-- ++bin, ++ff or ++enc on one save writes bytes the buffer's own options don't tell, so what is ours is not known:
		-- auto-save holds off until a plain save or a reload.
		if ev.event == "BufWritePost" and vim.v.cmdarg ~= "" then vim.b[ev.buf].ulvim_disk = "unknown" return end
		vim.b[ev.buf].ulvim_disk = version(name, ev.event == "BufWritePost" and ev.buf or nil)
	end,
})

-- Reload files changed on disk: on focus, after a terminal, and the moment a watched
-- file changes while its window is visible but unfocused (ISC-88, ISC-89, ISC-110).
au({ "FocusGained", "TermClose", "TermLeave" }, {
	callback = function()
		if vim.o.buftype ~= "nofile" then vim.cmd("checktime") end
	end,
})

local watchers = {} -- buf -> { name, handle, timer }; no handle while the file is gone
local function unwatch(buf)
	local w = watchers[buf]
	if not w then return end
	watchers[buf] = nil
	if w.handle then w.handle:close() end -- closing stops it too; a handle only stopped is never freed (ISC-231)
	w.timer:close()
end
local watch
function watch(buf)
	local name = vim.api.nvim_buf_get_name(buf)
	if watchers[buf] and watchers[buf].name == name then return end
	unwatch(buf) -- a buffer saved under a new name follows its new file (ISC-230)
	if name == "" or vim.bo[buf].buftype ~= "" then return end
	local handle = vim.uv.new_fs_event()
	if not handle then return end
	local timer = vim.uv.new_timer()
	local w = { name = name, handle = handle, timer = timer }
	local ok = handle:start(name, {}, function()
		timer:stop()
		timer:start(100, 0, vim.schedule_wrap(function()
			if vim.api.nvim_buf_is_valid(buf) then vim.cmd("checktime " .. buf) end
			-- Editors and agents often replace the file (rename over it); re-arm on the new inode.
			if watchers[buf] == w then
				unwatch(buf)
				watch(buf)
			end
		end))
	end)
	watchers[buf] = w
	if ok then return end
	-- Deleted, or not back yet from being replaced: look again until it is (ISC-245) or the buffer goes.
	handle:close()
	w.handle = nil
	timer:start(500, 0, vim.schedule_wrap(function()
		if watchers[buf] ~= w then return end
		unwatch(buf)
		watch(buf)
		if watchers[buf] and watchers[buf].handle then vim.cmd("checktime " .. buf) end
	end))
end
au({ "BufReadPost", "BufWritePost" }, { callback = function(ev) watch(ev.buf) end })
-- Unloading comes before deleting and wiping too. A buffer still unloaded a moment later (:edit! loads it straight
-- back) has been closed, so the next read is a new open: its line and its history entry are due again (ISC-246).
au("BufUnload", {
	callback = function(ev)
		unwatch(ev.buf)
		vim.schedule(function()
			if not vim.api.nvim_buf_is_valid(ev.buf) or vim.api.nvim_buf_is_loaded(ev.buf) then return end
			vim.b[ev.buf].ulvim_last_loc, vim.b[ev.buf].ulvim_open_logged = nil, nil
		end)
	end,
})

-- Create missing parent directories on write.
au("BufWritePre", {
	callback = function(ev)
		if ev.match:match("^%w%w+:[\\/][\\/]") then return end
		vim.fn.mkdir(vim.fn.fnamemodify(vim.uv.fs_realpath(ev.match) or ev.match, ":p:h"), "p")
	end,
})

-- q closes help, man, quickfix and similar windows, and Neovim with the last one: a pager has only that (ISC-247).
au("FileType", {
	pattern = { "help", "man", "qf", "checkhealth", "lspinfo", "notify", "startuptime", "nvim-undotree", "nvim-pack" },
	callback = function(ev)
		vim.bo[ev.buf].buflisted = false
		vim.keymap.set("n", "q", "<Cmd>quit<CR>", { buffer = ev.buf, silent = true, desc = "Close window" })
	end,
})

-- Secret and temp files keep no persistent undo and no open-history line (ISC-171, lua/ulvim/secret.lua).
local secret = require("ulvim.secret")
-- Before the buffer is read (when Neovim would load an undo file) and before any write
-- (when it would save one), and again when the buffer takes a new name.
au({ "BufReadPre", "BufNewFile", "BufFilePost", "BufWritePre" }, {
	callback = function(ev)
		local read = ev.event == "BufReadPre" or ev.event == "BufNewFile"
		if secret.of(ev.buf, read and ev.file or nil) then vim.bo[ev.buf].undofile = false end
	end,
})

-- Plain-text open history, one JSON line per open, for picker ranking (ISC-107).
au("BufReadPost", {
	callback = function(ev)
		-- One line per buffer: a reload after an agent edits the file fires BufReadPost again,
		-- and that is not an open (change time measured worse as a ranking signal).
		if vim.b[ev.buf].ulvim_open_logged or vim.g.ulvim_open_history_readonly then return end
		local history = vim.g.ulvim_open_history or (vim.fn.stdpath("state") .. "/open-history.jsonl")
		local name = vim.api.nvim_buf_get_name(ev.buf)
		if name == "" or vim.bo[ev.buf].buftype ~= "" or secret.of(ev.buf) then return end
		vim.b[ev.buf].ulvim_open_logged = true
		vim.fn.mkdir(vim.fs.dirname(history), "p")
		local fd = io.open(history, "a")
		if fd then
			fd:write(vim.json.encode({ ts = os.time(), file = name }) .. "\n")
			fd:close()
		end
	end,
})
