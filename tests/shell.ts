// Shell layer and agent install checks.
//   bun tests/shell.ts <defines|reach|widget|install|refuse|backups|check|doc|doc-parsers|doc-rollback|doc-command|rc-unwritable|unknown-flag|zdotdir|xdg|foreign-config|nvim-alias|layer-loaded>
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";

const ROOT = realpathSync(join(import.meta.dir, ".."));
const LAYER = join(ROOT, "shell/ulvim.zsh");
const word = (p: string) => `'${p.replace(/'/g, "'\\''")}'`; // a path as one shell word: a clone can live anywhere
const LAYER_WORD = word(LAYER);
// The names the public layer defines, no more and no fewer.
const NAMES = ["v", "vconf", "vf", "vo", "vs", "vk", "vc", "vd", "vp", "nlp", "fzp"];
const SOURCE_LINE = "[[ -r ~/.config/nvim/shell/ulvim.zsh ]] && source ~/.config/nvim/shell/ulvim.zsh";

// The installer runs below in throwaway homes; this machine's config folder must not reach them.
delete process.env.XDG_CONFIG_HOME;

const zsh = (script: string, env: Record<string, string> = {}, interactive = false) => {
  const p = Bun.spawnSync(["zsh", interactive ? "-ic" : "-fc", script], { env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
  return { code: p.exitCode, out: p.stdout.toString().trim(), err: p.stderr.toString().trim() };
};
// A fresh home with a ~/.zshrc that puts ~/.local/bin on PATH, so only the steps under test differ.
function sandbox(): string {
  const home = mkdtempSync(join(tmpdir(), "ulvim-home-"));
  writeFileSync(join(home, ".zshrc"), `export PATH="$HOME/.local/bin:$PATH"\n`);
  return home;
}
const install = (home: string, ...extra: string[]) => {
  const p = Bun.spawnSync([process.execPath, join(ROOT, "scripts/install.ts"), "--no-nvim", ...extra], { cwd: ROOT, env: { ...process.env, HOME: home, ZDOTDIR: home }, stdout: "pipe" });
  return { code: p.exitCode, res: JSON.parse(p.stdout.toString() || "{}") as { ok: boolean; steps: { step: string; ok: boolean; changed?: boolean; detail: string; next?: string }[] } };
};
// The shell blocks of a document, as written.
const fences = (doc: string) => [...readFileSync(join(ROOT, doc), "utf8").matchAll(/```sh\n([\s\S]*?)```/g)].map((m) => m[1]);
const step = (res: ReturnType<typeof install>["res"], name: string) => res.steps.find((s) => s.step === name);
const snapshot = (home: string) => JSON.stringify(["nvim", "ulvim"].map((n) => { try { const s = lstatSync(join(home, ".config", n)); return [n, s.isSymbolicLink(), s.mtimeMs]; } catch { return [n, null]; } })) + readFileSync(join(home, ".zshrc"), "utf8");

const checks: Record<string, () => [boolean, string]> = {
  // ISC-148: in a home whose ~/.config/nvim links to this repo, sourcing the layer in a clean zsh
  // defines every name; the file defines no other public name; every config path a name opens or
  // enters exists through that link.
  defines: () => {
    const home = mkdtempSync(join(tmpdir(), "ulvim-home-"));
    try {
      mkdirSync(join(home, ".config"));
      symlinkSync(ROOT, join(home, ".config/nvim"));
      const r = zsh(`source ${LAYER_WORD}; for n in ${NAMES.join(" ")}; do whence -w $n; done`, { HOME: home });
      const missing = NAMES.filter((n) => !new RegExp(`^${n}: (alias|function)$`, "m").test(r.out));
      const lines = readFileSync(LAYER, "utf8").split("\n").filter((l) => !l.trim().startsWith("#"));
      const defined = lines.map((l) => (l.match(/^\s*alias\s+([\w-]+)=/) ?? l.match(/^\s*function\s+([\w-]+)/))?.[1]).filter((n): n is string => !!n && !n.startsWith("_"));
      const extra = defined.filter((n) => !NAMES.includes(n));
      // Paths the names use: only alias and function lines, so the guarded source of an optional file is not one.
      const uses = lines.filter((l) => /^\s*(alias|function)\s/.test(l)).join("\n");
      const paths = [...uses.matchAll(/~\/(\.config\/nvim[^\s"]*)/g)].map((m) => m[1]);
      const absent = paths.filter((p) => !existsSync(join(home, p)));
      // nlp enters the folder plain nvim keeps its plugins in, wherever its data folder is.
      const nlp = ["", join(home, "data")].map((data) => {
        const opt = join(home, data ? "data" : ".local/share", "nvim/site/pack/core/opt");
        mkdirSync(opt, { recursive: true });
        return zsh(`source ${LAYER_WORD}; eval nlp && pwd -P`, { HOME: home, XDG_DATA_HOME: data }).out === realpathSync(opt);
      });
      const ok = r.code === 0 && !r.err && missing.length === 0 && extra.length === 0 && paths.length > 0 && absent.length === 0 && nlp.every(Boolean);
      return [ok, `nlp enters the plugin folder ${nlp[0]}, under XDG_DATA_HOME ${nlp[1]}; ${NAMES.length - missing.length}/${NAMES.length} defined${missing.length ? ` (missing ${missing})` : ""}; ${extra.length} other names${extra.length ? ` (${extra})` : ""}; ${paths.length} config paths, ${absent.length} absent${absent.length ? ` (${absent})` : ""}${r.err ? `; stderr: ${r.err}` : ""}`];
    } finally { rmSync(home, { recursive: true, force: true }); }
  },
  // ISC-149: the layer reaches the repo only through the ~/.config/nvim link and never requires a module.
  reach: () => {
    const src = readFileSync(LAYER, "utf8").split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
    // Repo paths: this checkout's own location (absolute, or relative to home unless it is the
    // link itself), and any absolute home path. Derived at run time, so no folder is named here.
    const rel = relative(homedir(), ROOT);
    const named = [ROOT, ...(!rel.startsWith("..") && rel !== ".config/nvim" ? [rel] : [])];
    const repoPaths = named.reduce((n, p) => n + src.split(p).length - 1, 0) + (src.match(/\/(?:Users|home)\//g) ?? []).length;
    const requires = (src.match(/require\s*\(?\s*["']ulvim/g) ?? []).length + (src.match(/lua\s+require/g) ?? []).length;
    return [repoPaths === 0 && requires === 0, `${repoPaths} repo paths, ${requires} requires`];
  },
  // ISC-235: half a command typed at a real prompt (a pseudo-terminal), Ctrl-Space, the rest, Enter: the whole
  // command runs. fzp is a stand-in that opens and closes at once.
  widget: () => {
    const home = mkdtempSync(join(tmpdir(), "ulvim-home-"));
    try {
      writeFileSync(join(home, ".zshrc"), `PS1='> '\nsource ${LAYER_WORD}\nfunction fzp() { print finder-ran }\n`);
      const r = zsh([
        "zmodload zsh/zpty",
        "function drain() { local c; sleep 1; while zpty -r -t p c; do print -rn -- $c; done }",
        "zpty -b p zsh -i; drain",
        "zpty -w -n p 'print half-'; drain",
        "zpty -w -n p $'\\0'; drain",
        "zpty -w p '$((40+2))'; drain; drain",
        "zpty -d p",
      ].join("\n"), { HOME: home, ZDOTDIR: home });
      const ran = /finder-ran/.test(r.out), kept = /half-42/.test(r.out);
      return [ran && kept, `finder ran ${ran}, half-typed command kept ${kept}`];
    } finally { rmSync(home, { recursive: true, force: true }); }
  },
  // ISC-150: a fresh home gets both links and one source line; a second run changes nothing.
  install: () => {
    const home = sandbox();
    try {
      const a = install(home);
      const before = snapshot(home);
      const b = install(home);
      const lines = readFileSync(join(home, ".zshrc"), "utf8").split("\n").filter((l) => l.trim() === SOURCE_LINE).length;
      const links = ["nvim", "ulvim"].every((n) => realpathSync(join(home, ".config", n)) === ROOT);
      const rerunQuiet = b.res.steps.every((s) => !s.changed) && snapshot(home) === before;
      const live = zsh("alias vf; whence -w fzp", { HOME: home, ZDOTDIR: home }, true);
      const ok = a.code === 0 && b.code === 0 && links && lines === 1 && rerunQuiet && /vf=/.test(live.out) && /fzp: function/.test(live.out);
      return [ok, `exit ${a.code}/${b.code}, links ${links}, source lines ${lines}, rerun changed nothing ${rerunQuiet}, shell sees layer ${/fzp: function/.test(live.out)}`];
    } finally { rmSync(home, { recursive: true, force: true }); }
  },
  // ISC-151: an existing real config is refused and left byte-for-byte alone.
  refuse: () => {
    const home = sandbox();
    try {
      const dir = join(home, ".config/nvim");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "init.lua"), "-- someone else's config\n");
      const r = install(home);
      const s = step(r.res, "link ~/.config/nvim");
      const kept = !lstatSync(dir).isSymbolicLink() && readFileSync(join(dir, "init.lua"), "utf8") === "-- someone else's config\n";
      const ok = r.code === 1 && s?.ok === false && /mv -- ~\/\.config\/nvim /.test(s?.next ?? "") && kept;
      return [ok, `exit ${r.code}, step ok ${s?.ok}, next "${s?.next}", kept ${kept}`];
    } finally { rmSync(home, { recursive: true, force: true }); }
  },
  // ISC-239: a backup already sits where the first idea would put one. Each printed fix is run as printed: what was
  // in the way moves, and the old backup is still there.
  backups: () => {
    const out: string[] = [];
    let ok = true;
    for (const [label, name, args] of [["config", ".config/nvim", ["--no-nvim"]], ["launcher", ".local/bin/nvim", []]] as [string, string, string[]][]) {
      const home = sandbox();
      try {
        const path = join(home, name);
        mkdirSync(join(path, ".."), { recursive: true });
        mkdirSync(join(home, "theirs"));
        if (label === "config") symlinkSync(join(home, "theirs"), path);
        else writeFileSync(path, "theirs");
        writeFileSync(`${path}.bak`, "the first backup");
        const p = Bun.spawnSync([process.execPath, join(ROOT, "scripts/install.ts"), "--check", ...args], { cwd: ROOT, env: { ...process.env, HOME: home, ZDOTDIR: home }, stdout: "pipe" });
        const s = step(JSON.parse(p.stdout.toString() || "{}"), label === "config" ? "link ~/.config/nvim" : "neovim");
        const cmd = s?.next?.match(/mv [^,)]+/)?.[0] ?? "";
        Bun.spawnSync(["sh", "-c", cmd], { env: { ...process.env, HOME: home }, stderr: "ignore" });
        let kept = false;
        try { kept = readFileSync(`${path}.bak`, "utf8") === "the first backup"; } catch { /* replaced by what was moved */ }
        const moved = !!cmd && !existsSync(path);
        if (!kept || !moved) ok = false;
        out.push(`${label}: ${cmd || "no command"}: moved ${moved}, old backup kept ${kept}`);
      } finally { rmSync(home, { recursive: true, force: true }); }
    }
    return [ok, out.join("; ")];
  },
  // ISC-152: --check names all six steps and changes nothing.
  check: () => {
    const home = sandbox();
    try {
      const before = snapshot(home);
      const r = install(home, "--check");
      const names = r.res.steps.map((s) => s.step);
      const want = ["tree-sitter", "neovim", "link ~/.config/nvim", "link ~/.config/ulvim", "zshrc source line", "~/.local/bin on PATH"];
      const all = want.every((w) => names.includes(w));
      const unchanged = snapshot(home) === before && !existsSync(join(home, ".config/nvim"));
      return [all && unchanged, `${names.length} steps (${all ? "all six" : "missing some"}), unchanged ${unchanged}`];
    } finally { rmSync(home, { recursive: true, force: true }); }
  },
  // ISC-213: a ~/.zshrc or ~/.config the installer cannot use is a step that is not ok, never a thrown error.
  "rc-unwritable": () => {
    const raw = (home: string, ...extra: string[]) => {
      const p = Bun.spawnSync([process.execPath, join(ROOT, "scripts/install.ts"), "--no-nvim", ...extra], { cwd: ROOT, env: { ...process.env, HOME: home, ZDOTDIR: home }, stdout: "pipe", stderr: "pipe" });
      let res: { steps?: { step: string; ok: boolean; detail: string; next?: string }[] } = {};
      try { res = JSON.parse(p.stdout.toString().trim().split("\n").pop() || "{}"); } catch { /* scored below */ }
      return { code: p.exitCode, res, err: p.stderr.toString() };
    };
    const cases: Record<string, (home: string) => void> = {
      "read-only zshrc": (h) => { writeFileSync(join(h, ".zshrc"), ""); chmodSync(join(h, ".zshrc"), 0o444); },
      "broken-link zshrc": (h) => symlinkSync(join(h, "missing/.zshrc"), join(h, ".zshrc")),
      "folder zshrc": (h) => mkdirSync(join(h, ".zshrc")),
      "file ~/.config": (h) => { writeFileSync(join(h, ".zshrc"), ""); writeFileSync(join(h, ".config"), "not a folder"); },
    };
    const results: string[] = [];
    let ok = true;
    for (const [label, make] of Object.entries(cases)) {
      for (const mode of [[], ["--check"]]) {
        const home = mkdtempSync(join(tmpdir(), "ulvim-rc-"));
        try {
          make(home);
          const r = raw(home, ...mode);
          const steps = r.res.steps ?? [];
          const bad = steps.filter((s) => !s.ok);
          const pass = r.code === 1 && steps.length === 6 && bad.length > 0 && bad.every((s) => !!s.next) && !/at \S+\.ts:\d+/.test(r.err);
          if (!pass) { ok = false; results.push(`${label}${mode.length ? " --check" : ""}: exit ${r.code}, ${steps.length} steps`); }
        } finally {
          try { chmodSync(join(home, ".zshrc"), 0o644); } catch { /* not every case has one */ }
          rmSync(home, { recursive: true, force: true });
        }
      }
    }
    return [ok, ok ? `${Object.keys(cases).length * 2} cases, each six JSON steps with the fix named, no stack trace` : results.join("; ")];
  },
  // ISC-214: --help prints usage and an unknown flag exits 2; neither changes anything.
  "unknown-flag": () => {
    const home = sandbox();
    try {
      const before = snapshot(home);
      const run = (...a: string[]) => Bun.spawnSync([process.execPath, join(ROOT, "scripts/install.ts"), ...a], { cwd: ROOT, env: { ...process.env, HOME: home, ZDOTDIR: home }, stdout: "pipe", stderr: "pipe" });
      const help = run("--help");
      const typo = run("--chek");
      const unchanged = snapshot(home) === before && !existsSync(join(home, ".config"));
      const ok = help.exitCode === 0 && /usage:/.test(help.stdout.toString()) && typo.exitCode === 2 && /unknown argument: --chek/.test(typo.stdout.toString()) && unchanged;
      return [ok, `--help exit ${help.exitCode}; --chek exit ${typo.exitCode}; unchanged ${unchanged}`];
    } finally { rmSync(home, { recursive: true, force: true }); }
  },
  // ISC-215: with ZDOTDIR set (in the environment, or in ~/.zshenv) the source line goes in $ZDOTDIR/.zshrc.
  zdotdir: () => {
    const out: string[] = [];
    let ok = true;
    // banner: both startup files print text with no newline after it. space: the folder's name ends in one.
    for (const where of ["env", "zshenv", "interactive", "banner", "space"]) {
      const home = mkdtempSync(join(tmpdir(), "ulvim-zd-"));
      try {
        const folder = where === "space" ? ".config/zsh " : ".config/zsh";
        const banner = where === "banner" ? "print -n welcome\n" : "";
        const zd = join(home, folder);
        mkdirSync(zd, { recursive: true });
        writeFileSync(join(zd, ".zshrc"), `export PATH="$HOME/.local/bin:$PATH"\n${banner}`);
        const env: Record<string, string> = { ...process.env as Record<string, string>, HOME: home };
        if (where === "env") env.ZDOTDIR = zd;
        else { delete env.ZDOTDIR; writeFileSync(join(home, ".zshenv"), `${where === "interactive" ? "[[ -o interactive ]] && " : ""}export ZDOTDIR="$HOME/${folder}"\n${banner}`); }
        const p = Bun.spawnSync([process.execPath, join(ROOT, "scripts/install.ts"), "--no-nvim"], { cwd: ROOT, env, stdout: "pipe" });
        const res = JSON.parse(p.stdout.toString() || "{}") as { steps: { step: string; ok: boolean; detail: string }[] };
        const rc = res.steps.find((s) => s.step === "zshrc source line");
        const pathStep = res.steps.find((s) => s.step === "~/.local/bin on PATH");
        const inZd = readFileSync(join(zd, ".zshrc"), "utf8").includes(SOURCE_LINE);
        const notHome = !existsSync(join(home, ".zshrc"));
        const pass = p.exitCode === 0 && rc?.ok === true && rc.detail.includes(zd) && inZd && notHome && pathStep?.ok === true;
        if (!pass) ok = false;
        out.push(`${where}: exit ${p.exitCode}, line in $ZDOTDIR/.zshrc ${inZd}, ~/.zshrc untouched ${notHome}, PATH ok ${pathStep?.ok}`);
      } finally { rmSync(home, { recursive: true, force: true }); }
    }
    return [ok, out.join("; ")];
  },
  // ISC-233: nvim reads its config from XDG_CONFIG_HOME, so the links go there as well as in ~/.config, where the
  // shell layer reads it. A config already there is refused.
  xdg: () => {
    const out: string[] = [];
    let ok = true;
    for (const where of ["env", "zshenv", "zshrc", "taken"]) {
      const home = sandbox();
      try {
        const cfg = join(home, "cfg");
        const env: Record<string, string> = { ...process.env as Record<string, string>, HOME: home, ZDOTDIR: home };
        if (where === "env" || where === "taken") env.XDG_CONFIG_HOME = cfg;
        else writeFileSync(join(home, `.${where}`), 'export PATH="$HOME/.local/bin:$PATH" XDG_CONFIG_HOME="$HOME/cfg"\n');
        if (where === "taken") { mkdirSync(join(cfg, "nvim"), { recursive: true }); writeFileSync(join(cfg, "nvim/init.lua"), "-- theirs\n"); }
        const p = Bun.spawnSync([process.execPath, join(ROOT, "scripts/install.ts"), "--no-nvim"], { cwd: ROOT, env, stdout: "pipe" });
        const res = JSON.parse(p.stdout.toString() || "{}") as { steps: { step: string; ok: boolean; detail: string; next?: string }[] };
        const linked = (dir: string) => ["nvim", "ulvim"].every((n) => { try { return realpathSync(join(dir, n)) === ROOT; } catch { return false; } });
        const bad = res.steps.filter((s) => !s.ok);
        let pass = linked(join(home, ".config"));
        if (where === "taken") pass &&= p.exitCode === 1 && bad.length === 1 && bad[0].step.includes(join(cfg, "nvim")) && /mv /.test(bad[0].next ?? "") && readFileSync(join(cfg, "nvim/init.lua"), "utf8") === "-- theirs\n";
        else pass &&= p.exitCode === 0 && linked(cfg);
        if (!pass) ok = false;
        out.push(`${where}: ${pass ? "ok" : `exit ${p.exitCode}, linked there ${linked(cfg)}, not ok: ${bad.map((s) => s.step).join(", ") || "none"}`}`);
      } finally { rmSync(home, { recursive: true, force: true }); }
    }
    return [ok, out.join("; ")];
  },
  // ISC-232: an alias or function named nvim wins over PATH, so the installer looks at it. The home holds a finished
  // install with a stand-in nvim; --check runs every step and changes nothing.
  "nvim-alias": () => {
    const pin = (JSON.parse(readFileSync(join(ROOT, "neovim.json"), "utf8")) as { version: string }).version;
    const cases: [string, string, boolean][] = [
      ["none", "", true],
      ["alias to itself", "alias nvim='nvim -p'", true],
      ["alias to the pin", 'alias nvim="$HOME/.local/bin/nvim"', true],
      ["alias elsewhere", "alias nvim=/usr/bin/true", false],
      ["function", "function nvim() { /usr/bin/true }", false],
      ["alias over a function", "function nvim() { /usr/bin/true }\nalias nvim='nvim -p'", false],
    ];
    const wrong: string[] = [];
    for (const [label, line, want] of cases) {
      const home = mkdtempSync(join(tmpdir(), "ulvim-alias-"));
      try {
        const opt = join(home, ".local/opt/neovim");
        for (const d of [join(opt, `v${pin}/bin`), join(home, ".local/bin"), join(home, ".config")]) mkdirSync(d, { recursive: true });
        writeFileSync(join(opt, `v${pin}/bin/nvim`), `#!/bin/sh\necho "NVIM v${pin}"\n`, { mode: 0o755 });
        symlinkSync(join(opt, `v${pin}`), join(opt, "current"));
        symlinkSync(join(opt, "current/bin/nvim"), join(home, ".local/bin/nvim"));
        for (const n of ["nvim", "ulvim"]) symlinkSync(ROOT, join(home, ".config", n));
        writeFileSync(join(home, ".zshrc"), `${line}\n${SOURCE_LINE}\n`);
        const p = Bun.spawnSync([process.execPath, join(ROOT, "scripts/install.ts"), "--check"], { cwd: ROOT, env: { ...process.env, HOME: home, ZDOTDIR: home }, stdout: "pipe" });
        const s = step(JSON.parse(p.stdout.toString() || "{}"), "~/.local/bin on PATH");
        const named = want || (/alias|function/.test(s?.detail ?? "") && !!s?.next);
        if (s?.ok !== want || !named) wrong.push(`${label}: ok ${s?.ok}, ${s?.detail}`);
      } finally { rmSync(home, { recursive: true, force: true }); }
    }
    return [wrong.length === 0, wrong.length ? wrong.join("; ") : `${cases.length} of ${cases.length} cases`];
  },
  // ISC-251: ~/.local/bin is on PATH and the source line is in the file, but the file returns before it.
  "layer-loaded": () => {
    const home = sandbox();
    try {
      const a = install(home);
      writeFileSync(join(home, ".zshrc"), `export PATH="$HOME/.local/bin:$PATH"\nreturn 0\n${SOURCE_LINE}\n`);
      const s = step(install(home, "--check").res, "~/.local/bin on PATH");
      return [a.code === 0 && s?.ok === false && /shell\/ulvim\.zsh/.test(s.detail) && !!s.next, `loaded: exit ${a.code}; not loaded: step ok ${s?.ok}, ${s?.detail}`];
    } finally { rmSync(home, { recursive: true, force: true }); }
  },
  // ISC-216: another config at ~/.config/nvim never has its shell file sourced because of the installer.
  "foreign-config": () => {
    const home = sandbox();
    try {
      const sh = join(home, ".config/nvim/shell");
      mkdirSync(sh, { recursive: true });
      writeFileSync(join(sh, "ulvim.zsh"), `touch "$HOME/sourced"\n`);
      const a = install(home);
      const rc = readFileSync(join(home, ".zshrc"), "utf8");
      const added = rc.split("\n").some((l) => l.trim() === SOURCE_LINE);
      const ran = existsSync(join(home, "sourced"));
      const s = step(a.res, "zshrc source line");
      const first = a.code === 1 && !added && !ran && s?.ok === false && /link ~\/\.config\/nvim/.test(s?.next ?? "");
      // A line already there beside the foreign config is reported, never passed.
      writeFileSync(join(home, ".zshrc"), `${rc}\n${SOURCE_LINE}\n`);
      const s2 = step(install(home, "--check").res, "zshrc source line");
      const ranOnCheck = existsSync(join(home, "sourced"));
      const second = s2?.ok === false && /not linked to this repo/.test(s2?.detail ?? "") && !ranOnCheck;
      // However the line is worded and whichever startup file holds it, --check never runs their file.
      const ranBy = [".zshrc", ".zshenv"].filter((f) => {
        writeFileSync(join(home, ".zshrc"), rc);
        writeFileSync(join(home, f), "source ~/.config/nvim/shell/ulvim.zsh\n");
        install(home, "--check");
        const hit = existsSync(join(home, "sourced"));
        rmSync(join(home, "sourced"), { force: true });
        return hit;
      });
      return [first && second && ranBy.length === 0, `reworded line run from ${ranBy.join(", ") || "neither startup file"}; exit ${a.code}; line added ${added}; their file run ${ran}; step ${s?.ok ? "ok" : "not ok"}: ${s?.detail}; present line reported ${second}; --check ran their file ${ranOnCheck}`];
    } finally { rmSync(home, { recursive: true, force: true }); }
  },
  // ISC-153: INSTALL.md gives an agent the outcome, the command, the check, and the refusals.
  doc: () => {
    const f = join(ROOT, "INSTALL.md");
    if (!existsSync(f)) return [false, "no INSTALL.md"];
    const t = readFileSync(f, "utf8");
    const parts: Record<string, boolean> = {
      agent: /written for the agent/i.test(t),
      outcome: /## Done looks like/.test(t),
      command: /bun scripts\/install\.ts\n/.test(t),
      check: /bun scripts\/install\.ts --check/.test(t),
      refusals: /## When a step is not ok/.test(t) && ["tree-sitter", "neovim", "link ~/.config/nvim", "zshrc source line", "~/.local/bin on PATH"].every((s) => t.includes(s)),
      names: NAMES.every((n) => t.includes(`\`${n}\``)),
    };
    const miss = Object.entries(parts).filter(([, v]) => !v).map(([k]) => k);
    return [miss.length === 0, miss.length ? `missing: ${miss}` : "outcome, command, check, refusals, all names"];
  },
  // ISC-234: the documented parser wait has a limit, and the check after it fails while a parser is missing or when
  // ULVim never loaded. Runs both commands as written: with an nvim that starts as if a build were still running, then
  // with no config, then for real.
  "doc-parsers": () => {
    const code = fences("INSTALL.md").join("");
    const loops = /^\s*(until|while)\b/m.test(code);
    const cmds = code.split("\n").filter((l) => /ulvim\.(ts_install|parsers)/.test(l));
    if (loops || cmds.length !== 2) return [false, `unbounded loop ${loops}, ${cmds.length} parser commands, want 2`];
    const dir = mkdtempSync(join(tmpdir(), "ulvim-doc-"));
    try {
      const waited = join(dir, "waited");
      // Startup asks what is missing first and is told nothing, so no build starts; the check asks again.
      const lua = `package.loaded["ulvim.ts_install"] = { pwait = function(_, ms) vim.fn.writefile({ tostring(ms) }, "${waited}") return false, "timeout" end } local n = 0 package.loaded["ulvim.parsers"] = { missing = function() n = n + 1 return n > 1 and { "lua" } or {} end }`;
      writeFileSync(join(dir, "nvim"), `#!/bin/sh\nexec "${Bun.which("nvim")}" --cmd 'lua ${lua}' "$@"\n`, { mode: 0o755 });
      const run = (cmd: string, env: Record<string, string> = {}) => Bun.spawnSync(["sh", "-c", cmd], { cwd: ROOT, env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe", timeout: 60_000 }).exitCode;
      const PATH = `${dir}:${process.env.PATH ?? ""}`;
      run(cmds[0], { PATH });
      const limit = existsSync(waited) ? readFileSync(waited, "utf8").trim() : "none";
      const missing = run(cmds[1], { PATH }), none = run(cmds[1], { XDG_CONFIG_HOME: join(dir, "empty") }), built = run(cmds[1]);
      return [limit === "600000" && missing === 1 && none === 1 && built === 0, `waits at most ${limit} ms; the check exits ${missing} with a parser missing, ${none} without ULVim, ${built} with every parser`];
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
  // ISC-240: the rollback commands, run as written from the clone, take away our link and leave a person's own file and
  // their link to another config.
  "doc-rollback": () => {
    const part = readFileSync(join(ROOT, "INSTALL.md"), "utf8").split("## Roll back")[1]?.split("\n## ")[0] ?? "";
    const cmd = part.match(/```sh\n([\s\S]*?)```/)?.[1] ?? part.match(/`(rm [^`]*)`/)?.[1] ?? "";
    const home = sandbox();
    try {
      const at = (n: string) => join(home, ".config", n);
      mkdirSync(join(home, ".config"));
      mkdirSync(join(home, "other"));
      const run = () => Bun.spawnSync(["sh", "-c", cmd], { cwd: ROOT, env: { ...process.env, HOME: home }, stderr: "ignore" });
      symlinkSync(ROOT, at("nvim"));
      writeFileSync(at("ulvim"), "mine");
      run();
      const gone = !existsSync(at("nvim")), file = existsSync(at("ulvim"));
      symlinkSync(join(home, "other"), at("nvim"));
      run();
      const link = existsSync(at("nvim"));
      // a folder whose name is the clone's plus a line break is another folder
      const near = join(home, "clone\n");
      mkdirSync(join(home, "clone"));
      mkdirSync(near);
      rmSync(at("nvim"));
      symlinkSync(near, at("nvim"));
      Bun.spawnSync(["sh", "-c", cmd], { cwd: join(home, "clone"), env: { ...process.env, HOME: home }, stderr: "ignore" });
      const twin = existsSync(at("nvim"));
      return [!!cmd && gone && file && link && twin, `our link removed ${gone}; their file kept ${file}; their link kept ${link}, one to a near-same name too ${twin}`];
    } finally { rmSync(home, { recursive: true, force: true }); }
  },
  // ISC-241: with ~/ULVim already there git refuses to clone, and nothing in it may run.
  "doc-command": () => {
    const out: string[] = [];
    for (const doc of ["README.md", "INSTALL.md"]) {
      const cmd = fences(doc).find((c) => c.includes("git clone")) ?? "";
      const home = sandbox();
      try {
        mkdirSync(join(home, "bin"));
        mkdirSync(join(home, "ULVim/scripts"), { recursive: true });
        writeFileSync(join(home, "bin/git"), "#!/bin/sh\nexit 128\n", { mode: 0o755 });
        writeFileSync(join(home, "bin/bun"), `#!/bin/sh\necho ran >> "${home}/ran"\n`, { mode: 0o755 });
        Bun.spawnSync(["sh", "-c", cmd], { cwd: home, env: { ...process.env, HOME: home, PATH: `${home}/bin:/usr/bin:/bin` }, stderr: "ignore" });
        if (!cmd || existsSync(join(home, "ran"))) out.push(`${doc} ${cmd ? "ran the installer" : "has no install command"}`);
      } finally { rmSync(home, { recursive: true, force: true }); }
    }
    return [out.length === 0, out.join("; ") || "a failed clone runs nothing, README.md and INSTALL.md"];
  },
};

const name = process.argv[2] ?? "";
const fn = checks[name];
if (!fn) { console.log(`usage: bun tests/shell.ts <${Object.keys(checks).join("|")}>`); process.exit(2); }
const [ok, msg] = fn();
console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${msg}`);
process.exit(ok ? 0 : 1);
