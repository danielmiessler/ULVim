-- The tree-sitter parsers ULVim wants, and which of them are not built.
local M = {}

M.wanted = {
	"bash", "c", "diff", "dtd", "html", "javascript", "jsdoc", "json", "lua", "luadoc", "luap",
	"markdown", "markdown_inline", "printf", "python", "query", "regex", "toml", "tsx",
	"typescript", "vim", "vimdoc", "xml", "yaml",
}

-- Parsers only: asked for everything installed, nvim-treesitter also names a language that has just its queries.
function M.missing()
	local have = require("nvim-treesitter").get_installed("parsers")
	return vim.tbl_filter(function(p) return not vim.list_contains(have, p) end, M.wanted)
end

return M
