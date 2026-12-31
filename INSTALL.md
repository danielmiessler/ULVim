# Installing ULVim

This file is written for the agent doing the install. The person asked for ULVim; you set it up, prove it works, and tell them what you did. Don't hand them steps you can run yourself, and ask before you delete or move anything of theirs.

## Done looks like

- `nvim` (and `v`, `$EDITOR`, git's editor) is the upstream Neovim release pinned in `neovim.json`, installed under `~/.local/opt/neovim` and reached through `~/.local/bin/nvim`. `shell/ulvim.zsh` puts `~/.local/bin` at the front of PATH, so in a new shell that `nvim` wins over any other one (Homebrew's, say).
- `~/.config/nvim` is a link to the clone, so plain `nvim` runs ULVim. `~/.config/ulvim` is a second link to the same clone, used as a test sandbox (`NVIM_APPNAME=ulvim`). When `XDG_CONFIG_HOME` names another folder, Neovim looks there instead, so the same two links are made there too; the ones in `~/.config` stay, because the shell layer reads them.
- `~/.zshrc` (or `$ZDOTDIR/.zshrc`; the installer's output names the file it used) sources `shell/ulvim.zsh` once and defines none of its names itself. New shells have:

| Name | Does |
|---|---|
| `v` | `nvim` |
| `vconf` | the config folder in oil |
| `vf` · `vo` (`vs`) · `vk` | edit the plugin list · options · keymaps |
| `vc` · `vd` · `vp` | cd to `lua/ulvim` · `lua` · `lua/ulvim/plugins` |
| `nlp` | cd to the folder holding the installed plugins |
| `fzp`, Ctrl-Space at the prompt | the ranked file finder (`:UlFind`) |

The layer also sets `EDITOR`, `VISUAL` and `MANPAGER` to Neovim.

## Install

Needs macOS (Apple silicon or Intel) with `git`, `zsh`, `bun`, Homebrew, the tree-sitter CLI 0.26 or newer (`brew install tree-sitter-cli`), and the Xcode Command Line Tools (the C compiler tree-sitter uses to build parsers; `xcode-select --install`). On Linux (x86-64 or arm64) it needs `git`, `zsh`, `bun`, `curl` and `tar` (they fetch and unpack the parsers and Neovim), a C compiler (on Debian or Ubuntu, `apt install build-essential`) and the same tree-sitter CLI, taken from its GitHub releases: check the file's `sha256sum` against the digest its release page shows, then `mkdir -p ~/.local/bin`, gunzip `tree-sitter-linux-x64.gz` (or `-arm64`) to `~/.local/bin/tree-sitter` and `chmod +x` it, which needs no root. ULVim does not pin or verify that binary; the person installing it does. `fd` is optional (`brew install fd`, or your package manager's `fd`): the file finder's indexer uses it for folders that are not git repos when it is installed, and walks them itself when it is not. The clone can live anywhere; the links point at it, so it has to stay where you put it.

```sh
git clone https://github.com/danielmiessler/ULVim.git ~/ULVim && cd ~/ULVim && bun scripts/install.ts
```

It prints one JSON line listing every step, and exits 0 only when all of them are ok. Rerunning it is safe: a step already done is left alone. `bun scripts/install.ts --check` reports the same steps and changes nothing. If the machine already has a Neovim setup, run the check first and tell the person what is in the way before you install.

## When a step is not ok

Every step that is not ok carries a `next` field with the fix. Apply it, then rerun the install. Below, `~/.zshrc` means the file the `zshrc source line` step names.

| Step | Why it stops | What you do |
|---|---|---|
| `zsh` | no `zsh` on PATH; the shell layer and the checks need it, so no other step runs | install zsh (on Debian or Ubuntu, `apt install zsh`), then rerun |
| `tree-sitter` | the CLI is missing or older than 0.26 (older ones fail every parser build silently) | `brew install tree-sitter-cli`, or `brew upgrade tree-sitter-cli`; on Linux, the release binary named in `next` |
| `neovim` | the download or its checksum failed, or `~/.local/bin/nvim` is the person's own | read the JSON from `bun scripts/nvim-install.ts`. A `sha256 mismatch` means stop and tell the person; never edit the pin to make it pass. `existing nvim` means that file is theirs: ask, then move it aside as `next` says |
| `link ~/.config/nvim` · `link ~/.config/ulvim` (and the same two under `XDG_CONFIG_HOME`) | an existing config, or a link to somewhere else, is in the way | the installer never replaces it. Ask the person, then run the `mv` in `next`, which names a backup nothing uses yet, and note that name for the rollback; then rerun. Old plugin data in `~/.local/share/nvim` is never deleted: on the first start, loose files and links in `site/pack/core/opt` there move to `site/pack/core/dropped`. Ask before deleting any of it |
| `zshrc source line` | `~/.zshrc` (or `$ZDOTDIR/.zshrc`) cannot be read or written, or it also defines some of the layer's names | if it cannot be written, add the two lines `next` names to the end of it yourself; if names clash, see the next row |
| `zshrc source line` (link) | `~/.config/nvim` is not linked to this repo, so the line would run another config's `shell/ulvim.zsh` | settle the `link ~/.config/nvim` row first, then rerun; the line is added only beside this repo's link |
| `zshrc source line` (names) | `~/.zshrc` also defines some of the layer's names, so whichever comes later wins | delete just those definitions from `~/.zshrc`; leave everything else in the file alone |
| `~/.local/bin on PATH` | an interactive zsh does not have `~/.local/bin` on PATH, or the `nvim` it runs is not the pinned one (a Homebrew or system `nvim` wins, or an alias or function named `nvim` does), or the shell did not load `shell/ulvim.zsh` at all. It is not checked while another config sits at `~/.config/nvim`. `shell/ulvim.zsh` puts `~/.local/bin` first, so this fails when the source line never runs (something in `~/.zshrc` returns before it) or a later line in `~/.zshrc` changes PATH again | follow `next`: make the ULVim source line the last PATH change in `~/.zshrc` (move later PATH lines above it, and leave the rest of the file alone), or ask before removing the other nvim (on a Mac, `brew uninstall neovim`) or the alias; then open a new shell and rerun. Don't add a PATH line of your own |

## Prove it

The checks run ULVim as `NVIM_APPNAME=ulvim` (the `~/.config/ulvim` link), which keeps its plugins in `~/.local/share/ulvim`, apart from the `~/.local/share/nvim` that plain `nvim` uses. So the first launch for the checks must use the same name. It installs the plugins pinned in `nvim-pack-lock.json`, starts building the tree-sitter parsers and waits for them, ten minutes at most; the next command exits 1 while any parser is missing, or when ULVim did not load. The shell you ran the installer from does not have the new PATH, so the block sets it first.

```sh
export PATH="$HOME/.local/bin:$PATH"   # what a new shell has: the pinned nvim first
bun scripts/install.ts --check     # every step ok
zsh -ic 'alias vf; whence -w fzp'  # the shell layer is live
NVIM_APPNAME=ulvim nvim --headless -c 'lua local t = package.loaded["ulvim.ts_install"]; if t then t:pwait(600000) end' +qa   # first start for the checks: plugins, then parsers
NVIM_APPNAME=ulvim nvim --headless -c 'lua local p = package.loaded["ulvim.parsers"]; if not p or #p.missing() > 0 then vim.cmd("cquit 1") end' +qa   # exit 0: ULVim loaded and every parser is built
out=$(NVIM_APPNAME=ulvim nvim --headless +qa 2>&1) && [ -z "$out" ] && echo clean   # prints clean: a start that works and says nothing
bun tests/run.ts                   # the public checks in CHECKS.md
```

If the parser check exits 1, run those two commands once more. If it still exits 1, stop and report what the first one printed: a missing C compiler, a tree-sitter CLI older than 0.26 and a blocked download are the usual causes.

Plain `nvim`, the one the person uses, installs its own copy of the plugins and parsers the same way on its first launch; run the same two commands without `NVIM_APPNAME=ulvim` if you want that done before you hand over. If a check fails, name it and say why rather than calling the install broken. `bun tests/run.ts --unattended` skips only the checks whose script declares it needs a live terminal.

## Roll back

1. From the clone, remove the links to it. A file, a folder or a link to anywhere else is left alone, and nothing in the clone is touched:

   ```sh
   for link in ~/.config/nvim ~/.config/ulvim "${XDG_CONFIG_HOME:-$HOME/.config}"/nvim "${XDG_CONFIG_HOME:-$HOME/.config}"/ulvim; do
     if [ -L "$link" ] && [ "$link" -ef . ]; then rm "$link"; fi
   done
   ```
2. Delete the two ULVim lines from the file the installer named (`~/.zshrc`, or `$ZDOTDIR/.zshrc`): the `# ULVim shell layer` comment and the `source` line after it. That also takes `~/.local/bin` back off the front of PATH.
3. Move any config you set aside back from the name it was given (`~/.config/nvim.bak`, or `.bak2` and up when that was taken), once nothing is at `~/.config/nvim`.
4. Optional, after asking, because some of it is the person's own history. Everything else ULVim created:

| Path | What it is |
|---|---|
| `~/.local/bin/nvim`, `~/.local/opt/neovim` | the pinned Neovim |
| `~/.neovim_undo` | persistent undo history for every file edited |
| `~/.nvimfolds` | saved folds and views |
| `~/.local/share/nvim`, `~/.local/state/nvim`, `~/.cache/nvim` | plain `nvim`'s plugins and parsers, its edit history (shada, the open history) and the file-finder index |
| `~/.local/share/ulvim`, `~/.local/state/ulvim`, `~/.cache/ulvim` | the same for `NVIM_APPNAME=ulvim`, the checks' copy |
| the clone | the distribution itself |

If Neovim was on the machine before ULVim, the `nvim` folders may hold its data too; ask before deleting them.

## A personal layer

ULVim is meant to be used as it ships; don't add one unless the person asks. If they do, keep their changes out of the distribution's files so pulling updates never conflicts. ULVim loads each of these only when it exists:

- `lua/user/`: their Lua layer. `lua/user/init.lua` is required during plugin setup (the key hints and the start screen read it) and may return a table with `clues` (extra key hints), `dashboard_keys` (extra start-screen keys) and `setup()` (keymaps, commands and plugin overrides), which runs last, after everything else. A layer that fails to load is reported and skipped.
- `shell/user.zsh`: their shell additions, sourced at the end of `shell/ulvim.zsh`, so it can add names or replace any of them.
- `search-roots.local.json`: their own search roots for the file finder; when present it is used instead of `search-roots.json`.
