// ISC-167: the finder index builds from the shipped search-roots.json in a home that lacks most
// of its roots, and lists every file in the roots that exist: a git repo, a checkout whose .git is a
// file, a plain folder (with fd and without it), and a folder whose .git git refuses. Nothing is
// indexed twice, overlapping roots included, and a tool that fails is reported, never read as "no
// files". Excludes name folders: a file whose own name is an excluded word ("build", "tmp") is still
// listed, and an excluded folder's files never are. A linked worktree is a copy and is left out.
//   bun tests/search_index.ts
// ISC-227: a search-roots.local.json the finder cannot use never stops startup.
//   bun tests/search_index.ts bad-roots
// ISC-248: nor does a user layer whose fields have the wrong shape.
//   bun tests/search_index.ts bad-layer
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GIT_ENV } from "./git_env";

const ROOT = join(import.meta.dir, "..");
const BUN = process.execPath;
const T = mkdtempSync(join(tmpdir(), "ulvim-idx-"));
const HOME = join(T, "home");
const put = (p: string, s = "x\n") => { mkdirSync(join(p, ".."), { recursive: true }); writeFileSync(p, s); };

if (process.argv[2] === "bad-roots" || process.argv[2] === "bad-layer") {
  // A copy of the config folder made of links, with its own broken search-roots.local.json or lua/user/init.lua. The
  // lockfile is a real copy, so nothing here can write to the repo's.
  const layer = process.argv[2] === "bad-layer";
  const config = join(T, "config/ulvim");
  mkdirSync(config, { recursive: true });
  for (const n of readdirSync(ROOT)) if (![".git", "search-roots.local.json", "nvim-pack-lock.json", "lua"].includes(n)) symlinkSync(join(ROOT, n), join(config, n));
  copyFileSync(join(ROOT, "nvim-pack-lock.json"), join(config, "nvim-pack-lock.json"));
  mkdirSync(join(config, "lua/user"), { recursive: true });
  symlinkSync(join(ROOT, "lua/ulvim"), join(config, "lua/ulvim"));
  const target = layer ? "lua/user/init.lua" : "search-roots.local.json";
  const lua = `vim.defer_fn(function()
    local msgs = {}
    for _, n in ipairs(Snacks.notifier.get_history()) do table.insert(msgs, tostring(n.level) .. " " .. tostring(n.msg)) end
    local ok, search = pcall(require, "ulvim.search")
    local grouped = pcall(vim.api.nvim_get_autocmds, { group = "ulvim" })
    io.stdout:write(vim.json.encode({ key = vim.fn.maparg("<C-Space>", "n") ~= "" or vim.fn.maparg("<C-Space>", "n", false, true).callback ~= nil,
      cmd = vim.fn.exists(":UlFind") == 2, autocmds = grouped, roots = ok and #search.roots or 0, msgs = msgs }))
    vim.cmd("qa!")
  end, 500)`.replace(/\n\s*/g, " ");
  const bad: string[] = [];
  if (!layer) { // a root with a command in backticks is a name like any other (ISC-253)
    writeFileSync(join(config, target), JSON.stringify({ projects: ["~/`touch ran`"] }));
    Bun.spawnSync(["nvim", "--headless", "-i", "NONE", "+qa!"], { cwd: T, env: { ...process.env, XDG_CONFIG_HOME: join(T, "config"), NVIM_APPNAME: "ulvim" }, timeout: 30_000 });
    if (existsSync(join(T, "ran"))) bad.push("a search root ran a command");
  }
  const files: Record<string, string> = layer ? { clues: "return { clues = true }", dashboard_keys: "return { dashboard_keys = { 'x' } }" } : { "trailing comma": '{ "projects": ["~/notes"], }', "null list": '{ "projects": null }', "text for a list": '{ "projects": "~/notes" }',
    "a list on top": "[]", "another field": '{ "projects": ["~/notes"], "extra": "~/x" }' };
  for (const [label, text] of Object.entries(files)) {
    writeFileSync(join(config, target), text);
    const p = Bun.spawnSync(["nvim", "--headless", "-i", "NONE", `+lua ${lua}`], { env: { ...process.env, XDG_CONFIG_HOME: join(T, "config"), NVIM_APPNAME: "ulvim" }, stdout: "pipe", stderr: "pipe", timeout: 30_000 });
    let r: { key?: boolean; cmd?: boolean; autocmds?: boolean; roots?: number; msgs?: string[] } = {};
    try { r = JSON.parse(p.stdout.toString()); } catch { /* scored below */ }
    const named = (r.msgs ?? []).filter((m) => m.includes(layer ? label : target) && /error/i.test(m)).length;
    if (!r.key || !r.cmd || !r.autocmds || !r.roots || named !== 1) bad.push(`${label}: key ${r.key}, :UlFind ${r.cmd}, autocmds ${r.autocmds}, roots ${r.roots}, errors naming it ${named}`);
  }
  rmSync(T, { recursive: true, force: true });
  const check = process.argv[2];
  console.log(bad.length ? `FAIL ${check} — ${bad.join("; ")}` : `PASS ${check} — ${Object.keys(files).length} unusable cases: startup whole, each named once`);
  process.exit(bad.length ? 1 : 0);
}

// ~/Projects exists; the other shipped roots (the config folder, ~/code, ~/src, ~/dev) do not.
put(join(HOME, "Projects/plain/notes.md"));
put(join(HOME, "Projects/plain/deep/a.lua"));
put(join(HOME, "Projects/plain/node_modules/skip.js"));
put(join(HOME, "Projects/plain/build/skip.js"));
put(join(HOME, "Projects/plain/tmp")); // a file named like an excluded folder
put(join(HOME, "Projects/plain/.ignore"), "ignored.md\n"); // fd's own ignore file: only the configured excludes count
put(join(HOME, "Projects/plain/ignored.md"));
put(join(HOME, "Projects/repo/tracked.ts"));
const git = (...a: string[]) => {
  const p = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false", ...a], { env: GIT_ENV, stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(`git ${a.join(" ")}: ${p.stderr.toString()}`);
};
git("init", "-q", join(HOME, "Projects/repo"));
put(join(HOME, "Projects/repo/build"));
put(join(HOME, "Projects/repo/café.md")); // git quotes this name unless asked not to
git("-C", join(HOME, "Projects/repo"), "add", "tracked.ts", "build", "café.md");
put(join(HOME, "Projects/repo/gone.md"));
git("-C", join(HOME, "Projects/repo"), "add", "gone.md");
// A submodule: git lists it as one entry, its files live in a repo of their own.
git("init", "-q", join(T, "inner"));
put(join(T, "inner/inner.md"));
git("-C", join(T, "inner"), "add", "inner.md");
git("-C", join(T, "inner"), "commit", "-q", "--no-verify", "-m", "x");
git("-c", "protocol.file.allow=always", "-C", join(HOME, "Projects/repo"), "submodule", "add", "-q", join(T, "inner"), "nested");
git("-C", join(HOME, "Projects/repo"), "commit", "-q", "--no-verify", "-m", "x");
rmSync(join(HOME, "Projects/repo/gone.md")); // deleted, the deletion not staged: git still lists it
git("-C", join(HOME, "Projects/repo"), "worktree", "add", "-q", join(HOME, "Projects/linked"));
// A checkout whose .git is a file and is no copy of anything, as a submodule's is.
mkdirSync(join(T, "gitdirs"));
git("init", "-q", "--separate-git-dir", join(T, "gitdirs/sub"), join(HOME, "Projects/sub"));
put(join(HOME, "Projects/sub/sub.md"));
put(join(HOME, "Projects/broken/real.md"));
mkdirSync(join(HOME, "Projects/broken/.git"), { recursive: true }); // an empty .git git will not read

const want = ["Projects/plain/notes.md", "Projects/plain/deep/a.lua", "Projects/plain/tmp", "Projects/plain/ignored.md", "Projects/repo/tracked.ts", "Projects/repo/build", "Projects/repo/café.md", "Projects/repo/nested/inner.md", "Projects/sub/sub.md", "Projects/broken/real.md"].map((p) => join(HOME, p));
const fails: string[] = [];
const nested = join(T, "nested-roots.json");
writeFileSync(nested, JSON.stringify({ projects: ["~/Projects/plain", "~/Projects/plain/deep", "~/Projects/plain/build"], excludes: ["node_modules", "build"] }));
// Two PATHs that hold git, and fd in one of them only, so each run is known to use the lister it is named for.
const fd = Bun.which("fd");
const tools = (name: string, bins: (string | null)[]) => {
  const dir = join(T, name);
  mkdirSync(dir);
  for (const b of bins) if (b) symlinkSync(b, join(dir, b.split("/").pop()!));
  return dir;
};
const runs = [...(fd ? [["with fd", tools("fd-path", [Bun.which("git"), fd])]] : []), ["without fd", tools("bare-path", [Bun.which("git")])]];
for (const [label, PATH] of runs) {
  if ((Bun.which("fd", { PATH }) !== null) !== (label === "with fd")) fails.push(`${label}: PATH does not match`);
  const out = join(T, `idx-${label.replace(" ", "-")}.txt`);
  writeFileSync(`${out}.tmp`, "another build's"); // a second build at work on the same index
  // exec keeps the process id, so the shell can take a name the script would build from it (ISC-254).
  const p = Bun.spawnSync(["/bin/sh", "-c", 'echo theirs > "$SEARCH_INDEX.$$.tmp"; exec "$0" "$1"', BUN, join(ROOT, "scripts/search-index.ts")], {
    env: { HOME, PATH, SEARCH_ROOTS: join(ROOT, "search-roots.json"), SEARCH_INDEX: out },
    stderr: "pipe",
  });
  if (!existsSync(`${out}.${p.pid}.tmp`)) fails.push(`${label}: took a file it did not make`);
  if (p.exitCode !== 0) { fails.push(`${label}: exit ${p.exitCode}: ${p.stderr.toString().trim().split("\n").pop()}`); continue; }
  const got = readFileSync(out, "utf8").split("\n").filter(Boolean);
  const missing = want.filter((w) => !got.includes(w));
  const dupes = got.length - new Set(got.map((g) => g.toLowerCase())).size;
  const skipped = got.some((g) => g.includes("/node_modules/") || g.includes("/build/"));
  const absent = got.filter((g) => !statSync(g, { throwIfNoEntry: false })?.isFile());
  if (absent.length) fails.push(`${label}: listed but not files: ${absent.map((a) => a.slice(HOME.length + 1)).join(", ")}`);
  let other = "";
  try { other = readFileSync(`${out}.tmp`, "utf8"); } catch { /* taken */ }
  if (other !== "another build's") fails.push(`${label}: used another build's temporary file`);
  const copies = got.some((g) => g.includes("/Projects/linked/"));
  const told = /git could not list \S*\/broken /.test(p.stderr.toString());
  if (missing.length || dupes || skipped || copies || !told) fails.push(`${label}: missing ${missing.map((m) => m.slice(HOME.length + 1)).join(", ") || "none"}, duplicates ${dupes}, excluded leaked ${skipped}, worktree copies ${copies}, git failure reported ${told}`);
  const n = Bun.spawnSync([BUN, join(ROOT, "scripts/search-index.ts")], { env: { HOME, PATH, SEARCH_ROOTS: nested, SEARCH_INDEX: out }, stderr: "pipe" });
  const twice = readFileSync(out, "utf8").split("\n").filter((g) => g.endsWith("/deep/a.lua")).length;
  // build is excluded inside plain and is a root of its own, so its file is listed through that root.
  const named = readFileSync(out, "utf8").split("\n").filter((g) => g.endsWith("/build/skip.js")).length;
  if (n.exitCode !== 0 || twice !== 1 || named !== 1) fails.push(`${label}, nested roots: exit ${n.exitCode}, deep/a.lua listed ${twice} times, build/skip.js ${named} times`);
}
rmSync(T, { recursive: true, force: true });
console.log(fails.length ? `FAIL search-index — ${fails.join("; ")}` : `PASS search-index — ${want.length} of ${want.length} files ${runs.map(([l]) => l).join(" and ")}${fd ? "" : " (fd is not installed here)"}, no duplicates, nested roots included, excludes held on folders only, git failure reported`);
process.exit(fails.length ? 1 : 0);
