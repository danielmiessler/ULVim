-- Image paste, <leader>ii and :PasteImage. The clipboard's image goes into a new file, so a paste never replaces one
-- (ISC-238), and its link goes under the cursor line. With no image there, an image's address or path is linked as it
-- is. Every program gets a list of arguments, never a shell command, and nothing asks the network (ISC-253).
local M = {}

-- Change these from lua/user/ with require("ulvim.images").setup({ ... }). dir, name and link can be functions, asked at
-- every paste.
M.config = {
	dir = "assets", -- beside the current file, or a full path
	name = function() return os.date("%y%m%d-%H%M%S") end,
	ext = "png",
	convert = nil, -- a program and its arguments that turn the PNG on stdin into the file's bytes on stdout
	link = nil, -- what is inserted, in place of the templates below
}
function M.setup(opts) M.config = vim.tbl_extend("force", M.config, opts or {}) end

-- What is inserted, by filetype; anywhere else the path alone. The cursor lands on $CURSOR, or at the end.
local LINKS = {
	markdown = "![Image]($PATH)",
	html = '<img src="$PATH" alt="$CURSOR">',
	rst = ".. image:: $PATH\n   :alt: $CURSOR\n   :width: 80%",
	asciidoc = 'image::$PATH[width=80%, alt="$CURSOR"]',
	org = "#+BEGIN_FIGURE\n[[file:$PATH]]\n#+CAPTION: $CURSOR\n#+NAME: fig:$LABEL\n#+END_FIGURE",
	tex = "\\begin{figure}[h]\n  \\centering\n  \\includegraphics[width=0.8\\textwidth]{$PATH}\n  \\caption{$CURSOR}\n  \\label{fig:$LABEL}\n\\end{figure}",
	typst = '#figure(\n  image("$PATH", width: 80%),\n  caption: [$CURSOR],\n) <fig-$LABEL>',
}
LINKS.plaintex = LINKS.tex
for _, ft in ipairs({ "vimwiki", "rmd", "quarto", "md" }) do LINKS[ft] = "![$CURSOR]($PATH)" end

local IMAGE = { png = true, jpg = true, jpeg = true }
local function is_image(name) return IMAGE[(name:match("%.(%w+)$") or ""):lower()] end
local function ask(option)
	if type(option) == "function" then return option() end
	return option
end

-- What a program writes to stdout, or nil when it fails, writes nothing or is not there.
local function run(cmd, stdin)
	local ok, res = pcall(function() return vim.system(cmd, { stdin = stdin, timeout = 30000 }):wait() end)
	return ok and res.code == 0 and res.stdout ~= "" and res.stdout or nil
end
local function clipboard_tool()
	if vim.fn.has("mac") == 1 then return { "pngpaste", "-" } end
	if vim.env.WAYLAND_DISPLAY and vim.fn.executable("wl-paste") == 1 then return { "wl-paste", "--type", "image/png" } end
	return { "xclip", "-selection", "clipboard", "-t", "image/png", "-o" }
end

-- `path` as seen from the folder `from`, both full.
local function relative(path, from)
	local up = ""
	while from ~= "/" and not vim.startswith(path, from .. "/") do from, up = vim.fs.dirname(from), up .. "../" end
	return up .. path:sub(from == "/" and 2 or #from + 2)
end
-- The clipboard's text when it is one image address, or one image path, which is given as seen from `from`.
local function clipboard_link(from)
	local text = vim.trim(vim.fn.getreg("+")):gsub("^(['\"])(.*)%1$", "%2"):gsub("^file://", "")
	if text:find("%c") then return nil end
	if text:match("^https?://[^/]+/.") then return is_image((text:gsub("[?#].*$", ""))) and text or nil end
	if not text:find("/", 1, true) or not is_image(text) then return nil end
	return relative(vim.fs.normalize(vim.fs.abspath(text), { expand_env = false }), from)
end

-- Puts the bytes in a new file, name-2 and up when the name is taken: only one program can create a name. Gives back the
-- path and what takes the file away again, or nil and why.
local function save(dir, name, ext, bytes)
	local had = vim.uv.fs_stat(dir)
	vim.fn.mkdir(dir, "p")
	local path, n, made = ("%s/%s.%s"):format(dir, name, ext), 1, nil
	local function undo() -- the name can hold someone else's file by now, and only an empty folder goes
		local now = made and vim.uv.fs_lstat(path)
		if now and now.ino == made.ino and now.dev == made.dev then vim.uv.fs_unlink(path) end
		if not had then vim.uv.fs_rmdir(dir) end
	end
	local fd, err, code = vim.uv.fs_open(path, "wx", 420) -- 0644
	while code == "EEXIST" do
		n = n + 1
		path = ("%s/%s-%d.%s"):format(dir, name, n, ext)
		fd, err, code = vim.uv.fs_open(path, "wx", 420)
	end
	if fd then
		made = vim.uv.fs_fstat(fd)
		local at, wrote, unclosed = 0, nil, nil
		while at < #bytes and not err do
			wrote, err = vim.uv.fs_write(fd, bytes:sub(at + 1))
			if wrote == 0 then err = "nothing could be written to " .. path end
			at = at + (wrote or 0)
		end
		_, unclosed = vim.uv.fs_close(fd)
		err = err or unclosed
	end
	if not err then return path, undo end
	undo()
	return nil, err
end

-- Inserts a template under the cursor line and leaves the cursor in it, typing.
local function insert(template, path)
	local file = vim.fs.basename(path)
	local name = file:gsub("%.%w+$", "")
	local values = { PATH = path, FILE = file, NAME = name, LABEL = name:gsub("%s+", "-"):lower() }
	local new = vim.split(template:gsub("%$(%u+)", values), "\n")
	local line, col = #new, #new[#new]
	for i, l in ipairs(new) do
		local at = l:find("$CURSOR", 1, true)
		if at then
			new[i], line, col = l:sub(1, at - 1) .. l:sub(at + #"$CURSOR"), i, at - 1
			break
		end
	end
	local row = vim.api.nvim_win_get_cursor(0)[1]
	vim.api.nvim_buf_set_lines(0, row, row, true, new)
	vim.api.nvim_win_set_cursor(0, { row + line, col })
	vim.cmd(col == #new[line] and "startinsert!" or "startinsert")
end

-- True once something is inserted, else nil and why. The file is made last, when only the insert can still fail.
local function paste()
	local buf, file = vim.api.nvim_get_current_buf(), vim.api.nvim_buf_get_name(0)
	if vim.bo.buftype ~= "" or not vim.bo.modifiable or file:find("^%a[%w+.-]+://") then return nil, "this buffer cannot be edited." end
	local base = file ~= "" and vim.fs.dirname(file) or vim.fn.getcwd()
	local template = LINKS[vim.bo.filetype] or "$PATH"
	local from = template == LINKS.tex and vim.fn.getcwd() or base -- tex reads paths from where it is run
	local function shown(path) return template:find("^!%[") and path:gsub(" ", "%%20") or path end

	local tool = clipboard_tool()
	local bytes = run(tool)
	if not bytes then
		local link = clipboard_link(from)
		if not link then return nil, vim.fn.executable(tool[1]) == 1 and "the clipboard holds no image and no link to one." or tool[1] .. " is not installed." end
		insert(template, shown(link))
		return true
	end
	if M.config.convert then bytes = run(M.config.convert, bytes) end
	if not bytes then return nil, M.config.convert[1] .. " could not convert the image." end

	local dir, link, name, ext = ask(M.config.dir), ask(M.config.link), ask(M.config.name), M.config.ext
	if vim.api.nvim_get_current_buf() ~= buf then return nil, "another buffer was opened meanwhile." end
	name = name:gsub("/", "-") -- one file name, never a path
	if is_image(name) or vim.endswith(name, "." .. ext) then name = name:gsub("%.%w+$", "") end
	dir = vim.fs.normalize(dir:find("^[/~]") and dir or base .. "/" .. dir, { expand_env = false })
	local path, undo = save(dir, name, ext, bytes)
	if not path then return nil, undo end
	local ok, err = pcall(insert, link or template, link and path or shown(relative(path, from)))
	if not ok then undo() end
	return ok, err
end

-- True, or false after saying why.
function M.paste()
	local ok, done, why = pcall(paste)
	if ok and done then return true end
	vim.notify("Image paste: " .. tostring(ok and why or done), vim.log.levels.ERROR)
	return false
end

return M
