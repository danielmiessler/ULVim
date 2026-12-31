-- Which buffers hold something that stays out of persistent undo and the open history (ISC-171). A secret by name: .env,
-- .env.*, *.pem, *.key, ssh keys (id_*). And anything under the system temp dir, except Neovim's own state dir, since
-- a home inside the temp dir keeps its files there. Both count wherever a link on the way leads, folder links included.
local M = {}

-- Every place a path passes through: the path at each link it crosses, and where it ends. The second value is true
-- when it never ends; no system follows more than 40 links. The third is each link itself, a folder on the way too.
local function places(path)
	local out, links = {}, {}
	for _ = 0, 40 do
		local at, parts, target = "", vim.split(path, "/", { trimempty = true }), nil
		for i, part in ipairs(parts) do
			if part == ".." then
				at = at:gsub("/[^/]*$", "")
			elseif part ~= "." then
				target = vim.uv.fs_readlink(at .. "/" .. part)
				if target then
					local rest = table.concat(vim.list_slice(parts, i), "/", 2)
					rest = rest ~= "" and "/" .. rest or ""
					table.insert(links, at .. "/" .. part)
					table.insert(out, at .. "/" .. part .. rest)
					path = (vim.startswith(target, "/") and target or at .. "/" .. target) .. rest
					break
				end
				at = at .. "/" .. part
			end
		end
		if not target then
			table.insert(out, at)
			return out, false, links
		end
	end
	return out, true, links
end
-- A folder is known by what it is on disk, not by its spelling: a Mac opens /tmp as /TMP too. By name as well, for one
-- that is not there yet.
local function id(dir)
	local s = vim.uv.fs_lstat(dir)
	return s and s.dev .. ":" .. s.ino
end
local function roots(dirs)
	local set = {}
	for _, d in ipairs(dirs) do
		for _, p in ipairs(d ~= "" and places(d) or {}) do
			set[p] = true
			set[id(p) or p] = true
		end
	end
	return set
end
local state, temp = roots({ vim.fn.stdpath("state") }), roots({ vim.uv.os_tmpdir() or "", "/tmp", "/var/tmp" })
-- Whether the closest of those folders above a path is a temp one.
local function in_temp(path)
	while path ~= "" and path ~= "/" do
		local i = id(path)
		if state[path] or state[i] then return false end
		if temp[path] or temp[i] then return true end
		path = vim.fs.dirname(path)
	end
	return false
end

-- "name", "temp" or nil for a path as it is on disk now.
function M.kind(path)
	local all, endless, links = places(path)
	if endless then return "name" end -- a chain with no end in sight is treated as a secret
	table.insert(all, vim.uv.fs_realpath(path) or path) -- spelled as the disk spells it
	for _, p in ipairs(vim.list_extend(links, all)) do
		local base = vim.fs.basename(p):lower()
		if base == ".env" or base:match("^%.env%.") or base:match("%.pem$") or base:match("%.key$") or base:match("^id_") then return "name" end
	end
	return vim.iter(all):any(in_temp) and "temp" or nil
end

-- What a buffer holds: "name", "temp" or nil. Asked first when the buffer is read, and the answer stays with the buffer:
-- a link that goes away or a new name can make it a secret, never plain again. Neovim resolves the folder links in a
-- buffer's full name, so what was typed is asked too: `opened`, which only a read knows, and the short name, which holds
-- what was typed until the current folder changes.
function M.of(buf, opened)
	local name = vim.api.nvim_buf_get_name(buf)
	for _, path in ipairs({ opened or name, vim.fn.bufname(buf), name }) do
		if vim.b[buf].ulvim_secret == "name" or path == "" then break end
		vim.b[buf].ulvim_secret = M.kind(vim.startswith(path, "/") and path or vim.fn.getcwd() .. "/" .. path) or vim.b[buf].ulvim_secret
	end
	return vim.b[buf].ulvim_secret
end

return M
