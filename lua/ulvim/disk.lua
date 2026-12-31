-- Which version of a file is on disk, as one string: its change time to the nanosecond, size, inode and a hash of
-- its bytes, or "none" when there is no file. The hash settles what the rest cannot: a rewrite in place can keep
-- the size and put the time back.
-- With a buffer, the bytes are the ones Neovim writes for it, not the ones on disk: right after a save, a file another
-- program has already replaced or deleted gives a version that is not the one on disk.
local function written(buf)
	local o = vim.bo[buf]
	local eol = (o.binary or o.fileformat == "unix") and "\n" or o.fileformat == "dos" and "\r\n" or "\r"
	local text = table.concat(vim.api.nvim_buf_get_lines(buf, 0, -1, false), eol)
	-- An empty buffer and one empty line look the same here, and only Neovim knows which it wrote. The file can't say:
	-- another program may have emptied it, or added that line, since.
	local nothing = text == "" and vim.api.nvim_buf_call(buf, vim.fn.wordcount).bytes == 0
	if not nothing then
		if o.endofline or (o.fixendofline and not o.binary) then text = text .. eol end
		if o.endoffile and not o.fixendofline then text = text .. "\26" end
	end
	local enc = o.fileencoding
	local unicode = enc == "" or enc:find("^u[tc]") ~= nil
	local bom = unicode and o.bomb and not o.binary and "\239\187\191" or ""
	if enc == "" or enc == "utf-8" then return bom .. text end
	if unicode and not enc:find("le$") then enc = enc .. "be" end -- how iconv names Neovim's utf-16, ucs-2 and ucs-4
	-- Some iconvs put a byte order mark in front unasked, so it is always asked for, and dropped when the file has none.
	if not unicode then return vim.iconv(text, "utf-8", enc) or "" end
	local mark = ({ ["2be"] = "\254\255", ["2le"] = "\255\254", ["4be"] = "\0\0\254\255", ["4le"] = "\255\254\0\0" })[(enc:find("4") and "4" or "2") .. enc:sub(-2)]
	local out = vim.iconv(text, "utf-8", enc) or ""
	if vim.startswith(out, mark) then out = out:sub(#mark + 1) end
	return (bom ~= "" and mark or "") .. out
end

return function(path, buf)
	local st = vim.uv.fs_stat(path)
	-- Gone right after a save: another program deleted or moved it, and no version on disk ever equals this one.
	if not st then return buf and "gone" or "none" end
	local bytes = ""
	if buf then
		bytes = written(buf)
	elseif st.type == "file" then
		local fd = io.open(path, "rb")
		if fd then
			bytes = fd:read("*a") or ""
			fd:close()
		end
	end
	return table.concat({ st.mtime.sec, st.mtime.nsec, st.size, st.ino, vim.fn.sha256(bytes) }, ":")
end
