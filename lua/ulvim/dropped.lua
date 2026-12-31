-- vim.pack deletes every loose file and link in its plugin folder, and puts the folder of a plugin ULVim used to install
-- back into the lockfile. So both move to site/pack/core/dropped before it runs, whatever they are, and nothing is ever
-- deleted (ISC-259). Only a folder stays: one ULVim never dropped, or one the lockfile names, since your own layer added it.
local dropped = { ["img-clip.nvim"] = true }
local ok, lines = pcall(vim.fn.readfile, vim.fn.stdpath("config") .. "/nvim-pack-lock.json")
local lock = ok and table.concat(lines) or ""
local core = vim.fn.stdpath("data") .. "/site/pack/core"
for name in vim.fs.dir(core .. "/opt") do
	local from = core .. "/opt/" .. name
	local there = vim.uv.fs_lstat(from)
	if there and not (there.type == "directory" and (not dropped[name] or lock:find('"' .. name .. '"', 1, true))) then
		pcall(vim.fn.mkdir, core .. "/dropped", "p")
		local own = vim.uv.fs_mkdtemp(core .. "/dropped/moved-XXXXXX") -- a new folder each time, so nothing there is replaced
		-- Stop here if it cannot move: vim.pack runs next.
		if not own or not vim.uv.fs_rename(from, own .. "/" .. name) then error("ULVim could not move " .. from .. " out of the plugin folder. Move it away, then start again.", 0) end
	end
end
