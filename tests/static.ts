// Static checks over the repo. Usage: bun tests/static.ts <check> [arg]
// Exit 0 = pass. Runs from the repo root.
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { GIT_ENV } from "./git_env";

const ROOT = join(import.meta.dir, "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === ".git" || name === ".harness") continue;
    const p = join(dir, name);
    statSync(p).isDirectory() ? walk(p, out) : out.push(p);
  }
  return out;
}
const files = (sub = "") => walk(join(ROOT, sub));
const rel = (p: string) => relative(ROOT, p);
const read = (p: string) => readFileSync(p, "utf8");
const lock = (): Record<string, unknown> => JSON.parse(read(join(ROOT, "nvim-pack-lock.json"))).plugins ?? {};
const grep = (re: RegExp, ps: string[]) => ps.filter((p) => re.test(read(p)));
const notInLock = (re: RegExp) => Object.keys(lock()).filter((k) => re.test(k));

// ---- ISC-254: what a script or check writes goes into a folder the system hands out new (mkdtemp) ----------------------
// Two ways to break that, whatever the spelling: a write, a delete or a rename whose target is a fixed name in a place
// others use too, followed through the variables that hold the path; and a name built from the process id or the clock.
const TEMP = String.raw`\btmpdir\(\)|\bos_tmpdir\b|\bTMPDIR\b|["'\`](?:/private)?(?:/var)?/tmp\b`;
const KEPT = String.raw`\bstdpath\(\s*["'](?:state|cache|data|log|run)["']|\.local/state|\.local/share|\.cache\b`; // a program keeps files there; a check does not
const CLOCK = String.raw`(?:\b(?:[\w.]*hrtime(?:\.bigint)?|Date\.now|performance\.now|os\.(?:time|date|clock)|vim\.fn\.(?:localtime|strftime|reltime)|Math\.random)\([^()]*\))(?!\s*[-*/<>])`;
const PATHLIKE = /^(?:await\s|assert\(|\(|realpathSync\(|resolve\(|join\(|[\w.]*joinpath\(|vim\.fn\.(?:stdpath|expand)\(|tmpdir\(|["'`]|[\w.]+(?:\[[^\]]*\])?!?\s*(?:$|[;,)]|\.\.|\?\?|\|\||or\b|\+))/;
// Which arguments of a call name what it writes, replaces or removes.
const WRITES: [RegExp, number[]][] = [
  [/\b(?:writeFileSync|writeFile|appendFileSync|appendFile|Bun\.write|rmSync|rm|rmdirSync|unlinkSync|unlink|truncateSync|createWriteStream|fs_unlink|fs_rmdir|vim\.fn\.delete|os\.remove)\(/g, [0]],
  [/\b(?:copyFileSync|cpSync|symlinkSync|linkSync|fs_copyfile|fs_symlink|fs_link|vim\.fn\.writefile|vim\.fn\.filecopy)\(/g, [1]],
  [/\b(?:renameSync|rename|fs_rename|os\.rename)\(/g, [0, 1]],
];
// The top-level parts of what follows `from`, up to where it closes: a call's arguments, or the right side of a "=".
function parts(text: string, from: number): string[] {
  const out: string[] = [];
  let depth = 0, at = from, quote = "";
  for (let i = from; ; i++) {
    const c = text[i];
    const end = c === undefined || (!quote && depth === 0 && /[)\]};\n]/.test(c));
    if (end || (!quote && depth === 0 && c === ",")) { out.push(text.slice(at, i).trim()); at = i + 1; }
    if (end) return out;
    if (quote) { if (c === "\\") i++; else if (c === quote) quote = ""; }
    else if (/["'`]/.test(c)) quote = c;
    else if (/[([{]/.test(c)) depth++;
    else if (/[)\]}]/.test(c)) depth--;
  }
}
function selfMade(path: string, source: string): number[] {
  const text = source.split("\n").map((l) => l.replace(path.endsWith(".lua") ? /(^|\s)--\s.*$/ : /(^|\s)\/\/\s.*$/, "")).join("\n");
  const line = (at: number) => text.slice(0, at).split("\n").length;
  const hits = new Set<number>();
  if (path.endsWith(".md")) { // the commands it gives: shell blocks, and the table rows of checks
    for (const m of text.matchAll(/```sh\n[\s\S]*?```|^\| ISC-\d+ \|.*$/gm)) for (const t of m[0].matchAll(/[\s=>"'`](?:\/private)?(?:\/var)?\/tmp\/|\$\{?TMPDIR|\$\$/g)) if (!/mktemp/.test(m[0])) hits.add(line(m.index + t.index));
    return [...hits];
  }
  const names = (set: Set<string>) => (set.size ? `|(?<![\\w."'\`/])(?:${[...set].map((n) => n.replace(/\./g, "\\.")).join("|")})(?![\\w(:=])` : "");
  // Every "names = values", the values split the way the names are.
  const sets = [...text.matchAll(/(?<![\w.])([\w.]+(?:\s*,\s*[\w.]+)*)\s*=(?![=>~])\s*/g)].flatMap((m) => {
    const left = m[1].split(/\s*,\s*/), right = parts(text, m.index + m[0].length);
    return left.map((n, i) => [n, right[i] ?? "", line(m.index)] as const);
  });
  const shared = path.startsWith("tests/") || path.startsWith("tools/") ? `${TEMP}|${KEPT}` : TEMP;
  const own = new Set<string>(), places = new Set<string>(), times = new Set<string>();
  // The first name in a path is the folder it is in: the run's own (from mkdtemp, or inside one that is), or a shared place.
  const inOwn = (v: string) => /mkdtemp/.test(v) || (own.has(v.match(/^(?:\(|`\$\{|(?:assert|realpathSync|resolve|join|[\w.]*joinpath)\()*([\w.]+)/)?.[1] ?? "") && PATHLIKE.test(v));
  const found = (v: string) => !inOwn(v) && new RegExp(shared + names(places)).test(v);
  for (let size = -1; size !== own.size;) {
    size = own.size;
    for (const [name, value] of sets) if (inOwn(value)) own.add(name);
  }
  for (let size = -1; size !== places.size;) { // a name used for both counts as shared
    size = places.size;
    for (const [name, value, at] of sets) if (PATHLIKE.test(value) && found(value) && !/its own record/.test(source.split("\n")[at - 1])) { places.add(name); own.delete(name); }
  }
  for (const [call, which] of WRITES) for (const m of text.matchAll(call)) {
    const args = parts(text, m.index + m[0].length);
    if (which.some((i) => args[i] && found(args[i]))) hits.add(line(m.index));
  }
  for (const [name, value] of sets) if (new RegExp(`^(?:tostring\\(|String\\()?${CLOCK}\\)?$`).test(value)) times.add(name);
  const time = `(?:${CLOCK}${names(times).replace("|", "|(?<![-*/<>]\\s*)")})(?!\\s*[-*/<>])`;
  const named = new RegExp(String.raw`\.\.\s*(?:tostring\()?${time}|${time}\)?\s*\.\.|\$\{\s*${time}\s*\}|["'\`]\s*\+\s*${time}|${time}\s*\+\s*["'\`]|(?:format|join|joinpath)\([^\n]*${time}|\bprocess\.pid\b|\b(?:os_)?getp[i]d\b`, "g");
  for (const m of text.matchAll(named)) hits.add(line(m.index));
  return [...hits].sort((a, b) => a - b);
}
// What the scan must catch, and what it must let through. § stands for nothing: it keeps this list out of the scan.
const CAUGHT: [string, string][] = [
  ["tests/a.ts", 'writeFile§Sync("/tmp/shot.png", x)'], ["tests/a.ts", 'const OUT =§ join(tmpdir(), "shots");\nconst f =§ join(OUT, "a.png");\nBun§.write(f, x)'],
  ["tests/a.ts", 'const dir =§ join(homedir(), ".local/state/ulvim/probe");\nrm§Sync(join(dir, "marker"))'], ["tests/a.ts", 'const p =§ join(dir, `x-${Date§.now()}`)'],
  ["tests/a.ts", 'const t =§ Date§.now();\nconst p =§ `${dir}/x-${t}`'], ["scripts/a.ts", 'const tmp =§ `${OUT}.${process§.pid}`'],
  ["scripts/a.ts", 'rename§Sync(a, join(process.env.TMPDIR ?? "/tmp", "x"))'],
  ["tests/a.lua", 'local d =§ vim.fn.stdpath("state") .. "/probe"\nlocal f, g =§ d .. "/theme", 1\nvim§.fn.writefile({}, f)'], ["tests/a.lua", 'local d =§ vim.fn.stdpath("state") .. "/probe/edit"\nvim§.fn.delete(d, "rf")'],
  ["tests/a.lua", 'local p =§ d .. "/new" .. vim.uv.hr§time() .. ".md"'], ["tests/a.lua", 'local p =§ d .. ("/secret%d"):format(vim.uv.hr§time())'], ["lua/a.lua", 'local p =§ d .. os§.time()'],
  ["CHECKS.md", "| ISC-1 | shots | 5 | `bun tests/capture.ts --out /§tmp/shots` |"],
];
const ALLOWED: [string, string][] = [
  ["tests/a.ts", 'const dir =§ mkdtempSync(join(tmpdir(), "x-"));\nwriteFile§Sync(join(dir, "a"), x);\nrm§Sync(dir, { recursive: true })'], ["tests/a.ts", 'const live =§ join(HOME, ".local/state/nvim/main.shada");\ncopyFile§Sync(live, join(dir, "main.shada"))'],
  ["tests/a.ts", "const t =§ Date§.now();\nconst secs =§ (Date§.now() - t) / 1000;\nconsole.log(`${secs} s`)"], ["tests/a.lua", 'local d =§ assert(vim.uv.fs_mkdtemp(vim.fn.stdpath("state") .. "/p-XXXXXX"))\nvim§.fn.delete(d, "rf")'],
  ["lua/a.lua", 'vim§.fn.writefile({ name }, vim.fn.stdpath("state") .. "/theme")'],
];

const checks: Record<string, (arg?: string) => [boolean, string]> = {
  "single-pack-add": () => {
    const hits = grep(/vim\.pack\.add\s*\(/, files("lua"));
    return [hits.length === 1 && rel(hits[0]) === "lua/ulvim/plugins/init.lua", hits.map(rel).join(", ")];
  },
  "no-lazyvim": () => {
    const hits = grep(/lazyvim|lazy\.nvim|VeryLazy/i, files().filter((p) => !/(^|\/)(ISA\.md|extraction\.md|README\.md|CHECKS\.md)$/.test(p) && !rel(p).startsWith("docs/") && !rel(p).startsWith("tests/") && !rel(p).startsWith("tools/")));
    return [hits.length === 0, hits.map(rel).join(", ") || "none"];
  },
  "snacks-adapter-only": () => {
    const hits = grep(/snacks\.picker\.(core|source)/, files("lua")).filter((p) => rel(p) !== "lua/ulvim/search/snacks_adapter.lua");
    return [hits.length === 0, hits.map(rel).join(", ") || "none"];
  },
  "own-temp": () => {
    const src = [...["scripts", "tests", "tools", "lua", "shell", "docs"].filter((d) => existsSync(join(ROOT, d))).flatMap((d) => files(d)), ...["ISA.md", "CHECKS.md", "README.md", "INSTALL.md"].map((f) => join(ROOT, f)).filter((p) => existsSync(p))];
    const hits = src.flatMap((p) => selfMade(rel(p), read(p)).map((n) => `${rel(p)}:${n}`));
    const scan = ([p, s]: [string, string]) => selfMade(p, s.replaceAll("§", "")).length > 0;
    const missed = CAUGHT.filter((s) => !scan(s)), wrong = ALLOWED.filter(scan);
    for (const [p, s] of missed) console.log(`the scan misses, in ${p}: ${s}`);
    for (const [p, s] of wrong) console.log(`the scan wrongly flags, in ${p}: ${s}`);
    return [hits.length + missed.length + wrong.length === 0, hits.join(", ") || `${src.length} files, none writes to a shared place or names one by the clock; ${CAUGHT.length - missed.length} of ${CAUGHT.length} known shapes caught`];
  },
  // ISC-253: a program gets a list of arguments. A command given as one text goes through a shell, whatever is in it.
  "no-shell": () => {
    const shell = /vim\.fn\.system(?:list)?\b|\bio\.popen\b|\bos\.execute\b|\b(?:jobstart|termopen|vim\.system)\(\s*["'\[(]|["'](?:sh|bash|zsh)["'],\s*["']-\w*c|vim\.cmd[.({"'\s]*(?:silent!?\s+|[%.\d,]*r(?:ead)?\s*)?!/;
    const hits = files("lua").flatMap((p) => read(p).split("\n").flatMap((l, i) => shell.test(l.replace(/(^|\s)--\s.*$/, "")) ? [`${rel(p)}:${i + 1}`] : []));
    return [hits.length === 0, hits.join(", ") || "none"];
  },
  // ISC-259: an install from before a plugin was dropped still has its folder. The next start removes it, prints nothing
  // and leaves the lockfile alone; one the lockfile names, as a layer of your own would have it, stays.
  "dropped-plugin": () => {
    const dir = mkdtempSync(join(tmpdir(), "ulvim-drop-"));
    try {
      const config = join(dir, "config/ulvim"), site = join(dir, "data/ulvim/site"), opt = join(site, "pack/core/opt"), old = join(opt, "img-clip.nvim"), src = join(dir, "src");
      const lockfile = join(config, "nvim-pack-lock.json"), have = join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local/share"), "ulvim/site");
      mkdirSync(config, { recursive: true });
      mkdirSync(site, { recursive: true });
      for (const n of readdirSync(ROOT)) if (n !== ".git" && n !== "nvim-pack-lock.json") symlinkSync(join(ROOT, n), join(config, n));
      for (const n of readdirSync(have)) if (n !== "pack") symlinkSync(join(have, n), join(site, n));
      for (const n of Object.keys(lock())) cpSync(join(have, "pack/core/opt", n), join(opt, n), { recursive: true });
      const git = (cwd: string, ...a: string[]) => {
        const p = Bun.spawnSync(["git", ...a], { cwd, env: GIT_ENV, stdout: "pipe", stderr: "pipe" });
        if (p.exitCode !== 0) throw new Error(`git ${a[0]}: ${p.stderr.toString().trim()}`);
        return p.stdout.toString().trim();
      };
      mkdirSync(src);
      git(src, "init", "-q");
      writeFileSync(join(src, "init.lua"), "one\n");
      git(src, "add", "-A");
      git(src, "commit", "-q", "-m", "one");
      const rev = git(src, "rev-parse", "HEAD"), text = read(join(ROOT, "nvim-pack-lock.json"));
      const named = text.replace('"lualine.nvim": {', `"img-clip.nvim": {\n      "rev": "${rev}",\n      "src": "${src}"\n    },\n    "lualine.nvim": {`);
      const start = (lockText: string | null = text) => {
        if (lockText === null) rmSync(lockfile, { force: true });
        else writeFileSync(lockfile, lockText);
        const p = Bun.spawnSync(["nvim", "--headless", "-i", "NONE", "+qa"], { env: { ...GIT_ENV, NVIM_APPNAME: "ulvim", XDG_CONFIG_HOME: join(dir, "config"), XDG_DATA_HOME: join(dir, "data"), XDG_STATE_HOME: join(dir, "state"), XDG_CACHE_HOME: join(dir, "cache") }, stdout: "pipe", stderr: "pipe", timeout: 120_000 });
        return p.exitCode === 0 && p.stdout.length + p.stderr.length === 0 && (lockText === null || read(lockfile) === lockText);
      };
      const aside = join(site, "pack/core/dropped"), moved = () => existsSync(aside) ? readdirSync(aside).map((n) => join(aside, n, "img-clip.nvim")).filter((p) => lstatSync(p, { throwIfNoEntry: false })) : [];
      // twice over: a clone holding an edit, a file of its own and a commit only a local tag names; then a link
      git(dir, "clone", "-q", src, old);
      const layer = start(named) && existsSync(old) && moved().length === 0;
      git(old, "commit", "-q", "--allow-empty", "-m", "mine");
      git(old, "tag", "mine");
      const mine = git(old, "rev-parse", "mine");
      git(old, "checkout", "-q", "--detach", rev);
      writeFileSync(join(old, "init.lua"), "mine\n");
      writeFileSync(join(old, "mine.lua"), "mine\n");
      const quiet = start(), [at] = moved();
      const whole = !existsSync(old) && !!at && read(join(at, "init.lua")) === "mine\n" && existsSync(join(at, "mine.lua")) && git(at, "rev-parse", "mine") === mine && mine !== rev;
      symlinkSync(src, old);
      const again = start(), links = moved().filter((p) => lstatSync(p).isSymbolicLink()).length;
      const both = again && !existsSync(old) && moved().length === 2 && links === 1 && read(join(src, "init.lua")) === "one\n";
      // a file where the plugin was, with the lockfile naming it or gone: moved whole, never deleted
      // loose things vim.pack would delete: a file and a link of the reader's own
      writeFileSync(join(opt, "notes.txt"), "mine\n");
      symlinkSync(src, join(opt, "my-link"));
      const calm = start(), kept = (n: string) => readdirSync(aside).map((d) => join(aside, d, n)).filter((p) => lstatSync(p, { throwIfNoEntry: false }));
      const loose = calm && kept("notes.txt").length === 1 && read(kept("notes.txt")[0]!) === "mine\n" && kept("my-link").length === 1 && read(join(src, "init.lua")) === "one\n";
      let files = 0;
      for (const l of [named, null]) {
        rmSync(old, { recursive: true, force: true }); // vim.pack installs again what the lockfile names
        writeFileSync(old, "mine\n");
        start(l);
        files += moved().filter((p) => lstatSync(p).isFile() && read(p) === "mine\n").length;
      }
      const filesKept = files === 3; // one after the first start, two after the second
      rmSync(old, { recursive: true, force: true });
      // where it cannot go aside, the start stops before vim.pack can delete the link
      rmSync(aside, { recursive: true, force: true });
      writeFileSync(aside, "in the way");
      symlinkSync(src, old);
      const stopped = !start() && lstatSync(old).isSymbolicLink();
      return [layer && quiet && whole && both && loose && filesKept && stopped, `dropped: one a layer added stays ${layer}; a changed copy moved whole ${whole}, quiet ${quiet}; a second one, a link, moved beside it ${both}; a loose file and link moved, not deleted ${loose}; a file moved with the lockfile naming it and with none ${filesKept}; kept in place when it cannot move ${stopped}`];
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
  // ISC-254: the throwaway repos stay the only ones written to when the caller's environment names another repo.
  "fixture-git": () => {
    const dir = mkdtempSync(join(tmpdir(), "ulvim-decoy-"));
    try {
      const decoy = join(dir, "decoy"), template = join(dir, "template");
      mkdirSync(decoy);
      mkdirSync(join(template, "info"), { recursive: true });
      writeFileSync(join(dir, "private.txt"), "private");
      symlinkSync(join(dir, "private.txt"), join(template, "info/leak"));
      const git = (...a: string[]) => { if (Bun.spawnSync(["git", ...a], { cwd: decoy, env: GIT_ENV }).exitCode !== 0) throw new Error(`git ${a[0]} failed`); };
      git("init", "-q");
      git("commit", "-q", "--allow-empty", "-m", "theirs");
      const all = () => (readdirSync(join(decoy, ".git"), { recursive: true }) as string[]).sort().map((f) => { const p = join(decoy, ".git", f); return statSync(p).isFile() ? f + new Bun.CryptoHasher("sha256").update(readFileSync(p)).digest("hex") : f; }).join("\n");
      const before = all(), bad: string[] = [];
      const env = { ...process.env, GIT_DIR: join(decoy, ".git"), GIT_WORK_TREE: decoy, GIT_INDEX_FILE: join(decoy, ".git/index"), GIT_TEMPLATE_DIR: template };
      const named = process.argv.slice(3); // another test file and its check, to run in place of these
      const runs = named.length ? [named] : [["tests/static.ts", "dropped-plugin"], ["tests/search_index.ts"]];
      for (const r of runs) {
        const p = Bun.spawnSync([process.execPath, ...r], { cwd: ROOT, env, stdout: "pipe", stderr: "pipe", timeout: 300_000 });
        if (p.exitCode !== 0) bad.push(`${r.join(" ")} failed: ${(p.stdout.toString() + p.stderr.toString()).trim().slice(-200)}`);
        if (all() !== before) { bad.push(`${r.join(" ")} wrote to the decoy`); break; }
      }
      // whoever builds a repo takes the clean environment
      const builders = files("tests").filter((p) => p.endsWith(".ts") && /"(init|commit|update-ref)", "-|"update-ref"/.test(read(p)));
      for (const p of builders) if (!read(p).includes("GIT_ENV")) bad.push(`${rel(p)} builds a repo without GIT_ENV`);
      return [bad.length === 0, bad.join("; ") || `${runs.length} runs with GIT_DIR and a template of theirs: their repo unchanged; ${builders.length} files build repos, all with a clean environment`];
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
  "no-python-files": () => {
    const hits = files().filter((p) => p.endsWith(".py"));
    return [hits.length === 0, hits.map(rel).join(", ") || "none"];
  },
  "no-python-calls": () => {
    // A line that runs something (popen, execute, system, jobstart, termopen, vim.cmd, !) and
    // names python. A tree-sitter parser name in a list runs nothing.
    const hits = grep(/(popen|execute|system|jobstart|termopen|vim\.cmd|:!|["']!)[^\n]*\bpython3?\b/, files("lua"));
    return [hits.length === 0, hits.map(rel).join(", ") || "none"];
  },
  "no-completion-plugin": () => {
    const hits = notInLock(/cmp|blink|copilot|snippet|luasnip|completion/i);
    return [hits.length === 0, hits.join(", ") || "none"];
  },
  "no-config-path": () => {
    // Only the installer and the tests that check the link it makes may name that path.
    const owners = ["static.ts", "shell.ts", "scripts/install.ts"];
    const hits = grep(/\.config\/nvim/, [...files("lua"), ...files("scripts"), ...files("tests")].filter((p) => !owners.some((o) => p.endsWith(o))));
    return [hits.length === 0, hits.map(rel).join(", ") || "none"];
  },
  "no-bare-chrome": () => {
    const hits = grep(/open["', ]+-a["', ]+Google Chrome/, files("lua"));
    return [hits.length === 0, hits.map(rel).join(", ") || "none"];
  },
  "one-color-owner": () => {
    const hits = grep(/nvim_set_hl\s*\(/, files("lua")).filter((p) => rel(p) !== "lua/ulvim/colors.lua");
    return [hits.length === 0, hits.map(rel).join(", ") || "none"];
  },
  "nvim-version": (min = "0.12.6") => {
    const v = Bun.spawnSync(["nvim", "--version"]).stdout.toString().match(/NVIM v(\d+)\.(\d+)\.(\d+)/);
    const [a, b, c] = min.split(".").map(Number);
    const ok = !!v && (Number(v[1]) * 1e6 + Number(v[2]) * 1e3 + Number(v[3])) >= a * 1e6 + b * 1e3 + c;
    return [ok, v?.[0] ?? "no nvim"];
  },
  "no-binary-history": () => {
    // Binary stores named in code, or a snacks source that writes its SQLite frecency store
    // (smart and recent default frecency on; only an explicit frecency = false keeps it off).
    const hits = grep(/sqlite|lmdb|\.dat\b|picker\.recent|picker\.smart|source\s*=\s*["'](recent|smart)["']|frecency\s*=\s*true/i, files("lua"));
    const adapter = read(join(ROOT, "lua/ulvim/search/snacks_adapter.lua"));
    const usesSnacksFrecency = /frecency/.test(adapter);
    return [hits.length === 0 && !usesSnacksFrecency, usesSnacksFrecency ? "ranking still reads snacks frecency (SQLite)" : hits.map(rel).join(", ") || "none"];
  },
  "no-live-preview": () => {
    // ISC-170: live-preview.nvim served any readable file over HTTP. Nothing may name it: the
    // lockfile, any Lua file, or any keymap or key hint the started editor defines.
    const re = /live[-_ ]?preview/i;
    const hits = [...notInLock(re).map((k) => `nvim-pack-lock.json: ${k}`)];
    if (re.test(read(join(ROOT, "nvim-pack-lock.json")))) hits.push("nvim-pack-lock.json text");
    hits.push(...grep(re, files().filter((p) => p.endsWith(".lua"))).map(rel));
    const lua = `local out = {}
for _, m in ipairs({ "n", "i", "x", "s", "o", "t", "c" }) do
  for _, k in ipairs(vim.api.nvim_get_keymap(m)) do table.insert(out, m .. " " .. k.lhs .. " " .. (k.rhs or "") .. " " .. (k.desc or "")) end
end
for _, c in ipairs(MiniClue and MiniClue.config.clues or {}) do
  if type(c) == "table" and c.desc then table.insert(out, "clue " .. tostring(c.keys) .. " " .. c.desc) end
end
table.insert(out, "cmd LivePreview=" .. vim.fn.exists(":LivePreview"))
io.stdout:write(vim.json.encode(out)) vim.cmd("qa!")`;
    const p = Bun.spawnSync(["nvim", "--headless", "-i", "NONE", `+lua vim.defer_fn(function() ${lua.replace(/\n/g, " ")} end, 300)`], {
      cwd: ROOT, env: { ...process.env, NVIM_APPNAME: process.env.NVIM_APPNAME ?? "ulvim" },
    });
    let maps: string[];
    try { maps = JSON.parse(p.stdout.toString()); } catch { return [false, `could not read keymaps: ${p.stderr.toString().slice(0, 200)}`]; }
    const cmd = maps.pop();
    if (cmd !== "cmd LivePreview=0") hits.push(cmd ?? "no command probe");
    hits.push(...maps.filter((m) => re.test(m)));
    return [hits.length === 0, hits.length ? hits.join(", ") : `none in the lockfile, ${files().filter((p) => p.endsWith(".lua")).length} Lua files or ${maps.length} keymaps and hints`];
  },
  // ISC-244: the probe that copies runs with stand-ins for every clipboard tool first on PATH; none may be called.
  "probe-clipboard": () => {
    const dir = mkdtempSync(join(tmpdir(), "ulvim-clip-"));
    try {
      const log = join(dir, "calls");
      for (const t of ["pbcopy", "pbpaste", "xclip", "xsel", "wl-copy", "wl-paste"]) writeFileSync(join(dir, t), `#!/bin/sh\necho ${t} >> "${log}"\n`, { mode: 0o755 });
      const p = Bun.spawnSync(["nvim", "--headless", "+luafile tests/probe.lua"], { cwd: ROOT, env: { ...process.env, NVIM_APPNAME: process.env.NVIM_APPNAME ?? "ulvim", PROBE: "copy-location", DISPLAY: ":0", PATH: `${dir}:${process.env.PATH}` }, stdout: "pipe", stderr: "pipe" });
      const calls = existsSync(log) ? read(log).trim().split("\n") : [];
      return [p.exitCode === 0 && calls.length === 0, `copy-location exit ${p.exitCode}, ${calls.length} clipboard calls${calls.length ? `: ${calls.join(", ")}` : ""}`];
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
  // ISC-247: q in the only window quits, for a man page and a help window. A q that does nothing is caught by the
  // cquit two seconds later.
  "pager-quit": () => {
    const bad = ["man", "help"].filter((ft) => {
      const p = Bun.spawnSync(["nvim", "--headless", "-i", "NONE", `+setfiletype ${ft}`, "+lua vim.defer_fn(function() vim.api.nvim_feedkeys('q', 't', false) end, 200) vim.defer_fn(function() vim.cmd('cquit 3') end, 2200)"],
        { cwd: ROOT, env: { ...process.env, NVIM_APPNAME: process.env.NVIM_APPNAME ?? "ulvim" }, stdout: "pipe", stderr: "pipe", timeout: 20_000 });
      return p.exitCode !== 0 || /E444/.test(p.stderr.toString());
    });
    return [bad.length === 0, bad.length ? `q does not quit: ${bad.join(", ")}` : "q quits from man and help"];
  },
  "no-lazygit-plugin": () => { const h = notInLock(/lazygit/i); return [h.length === 0, h.join(", ") || "none"]; },
  "no-noice": () => { const h = notInLock(/noice|nui\.nvim/i); return [h.length === 0, h.join(", ") || "none"]; },
  "no-which-key": () => { const h = notInLock(/which-key/i); return [h.length === 0, h.join(", ") || "none"]; },
  "no-flash": () => { const h = notInLock(/flash/i); return [h.length === 0, h.join(", ") || "none"]; },
};

const [name, arg] = process.argv.slice(2);
const fn = checks[name];
if (!fn) { console.log(`FAIL unknown check ${name}`); process.exit(2); }
const [ok, detail] = fn(arg);
console.log(`${ok ? "PASS" : "FAIL"} ${name} — ${detail}`);
process.exit(ok ? 0 : 1);
