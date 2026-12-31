# Changelog

## 0.0.4.0 — 2026-12-30
<!-- release: 8ff75072eb1d482708bf906a6a09b255e7913f32 -->
<!-- isc: ISC-58 -->

The release checks no longer need a second terminal program to run

## 0.0.3.1 — 2026-12-30
<!-- release: e68774b20d7d3871fe6305e7ae0e3c3fbf2df110 -->
<!-- isc: ISC-261 -->

Auto-save never writes over a file another program emptied or changed right after a save

## 0.0.3.0 — 2026-12-28
<!-- release: 8984450175a53c9d3918f5ec36d448e241484444 -->
<!-- isc: ISC-260 -->

Auto-save never puts back a file another program deleted right after a save

## 0.0.2.8 — 2026-12-27
<!-- release: 2e8b6ef9af6c4c40827e431ef1a3ea62a6d75aba -->
<!-- isc: ISC-256 -->

The checks of the public copy send none of your own git settings

## 0.0.2.7 — 2026-12-27
<!-- release: 409da22f5aa9ea3eb1ac911ddaf97d99985df46c -->
<!-- isc: ISC-240 -->

Rolling back removes a config link only when it reaches this very clone

## 0.0.2.6 — 2026-12-27
<!-- release: c7828d6cc421b46ae86a523d4728402ae7b725a4 -->
<!-- isc: ISC-90, ISC-259 -->

Loose files and links in the plugin folder move to site/pack/core/dropped instead of being deleted by vim.pack, and files reached through the temp folder keep no history however the folder is spelled

## 0.0.2.5 — 2026-12-27
<!-- release: f2f499a459070a9abccdcfa1ed7f281172bc883f -->
<!-- isc: ISC-90 -->

The README names two limits of Neovim itself: vim.pack deletes loose files in its plugin folder, and a change landing in the instant auto-save writes is lost. Since img-clip.nvim left, :ImgClipDebug, :ImgClipConfig, Windows clipboard support and PDF figures in TeX are gone, and pasting an image address no longer contacts the site

## 0.0.2.4 — 2026-12-26
<!-- release: 7842ee594410234bebc37ae7fcfa431fa2d3eb94 -->
<!-- isc: ISC-238, ISC-256 -->

require('ulvim.images').setup() works with no options

## 0.0.2.3 — 2026-12-26
<!-- release: bee30e41055a69d750d78c2dd1bbae9335644f6c -->
<!-- isc: ISC-259 -->

Anything where the old image plugin was moves aside, even with no lockfile, so nothing there is ever deleted

## 0.0.2.2 — 2026-12-26
<!-- release: d5b458c43317c05f0e5a662af80b65b5c3207f10 -->
<!-- isc: ISC-211, ISC-254, ISC-256, ISC-259 -->

The installer keeps whatever it moves out of the way in a new folder of its own. The old img-clip.nvim folder moves to site/pack/core/dropped in the data folder

## 0.0.2.1 — 2026-12-26
<!-- release: 2af01ddc7aa5546d97475395ca349155a764364e -->
<!-- isc: ISC-211, ISC-254, ISC-256, ISC-259 -->

The old img-clip.nvim folder is moved to dropped/ in the data folder, whatever is in it, and never deleted. The installer now keeps a link of your own that points at your own build inside its folder

## 0.0.2.0 — 2026-12-26
<!-- release: acda58e6afa625de41354e3ffc78a3c8462d4749 -->
<!-- isc: ISC-146, ISC-238, ISC-253, ISC-254, ISC-257, ISC-258, ISC-259 -->

ULVim now pastes images itself, without a plugin, a shell or a log of what you paste. An image path or address pasted into text stays text; Space i i still links one from the clipboard. The old img-clip.nvim folder is removed only if it is our untouched copy. If your own layer calls require('img-clip').setup(), change it to require('ulvim.images').setup()

## 0.0.1.2 — 2026-12-26
<!-- release: 659b08e4755ac6553433f5b776903ffdeb14d33e -->
<!-- isc: ISC-171, ISC-238, ISC-243, ISC-253, ISC-254 -->

Secret files are recognised through every link, no file name you type reaches a shell, and the installer keeps anything it did not make

## 0.0.1.1 — 2026-12-26
<!-- release: 1200b9f0a14e0e59d31bc5996b42c20fe3ddce2c -->
<!-- isc: ISC-90, ISC-171, ISC-238 -->

Files opened through a link to a secret keep no history, auto-save never overwrites another program's change it can see, and pasted images never replace each other

## 0.0.1.0 — 2026-12-26
<!-- release: d05b111cd14a4d3fe203984467b4752447394715 -->
<!-- isc: ISC-90, ISC-171, ISC-226, ISC-237, ISC-238, ISC-239, ISC-240, ISC-242, ISC-243 -->

Auto-save never overwrites a change made outside the editor, install and rollback touch only their own files, secret files keep no history, and cancelling a search never drops unsaved work

