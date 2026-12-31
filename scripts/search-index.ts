// Builds the file index the ranked picker reads: one path per
// line for every searchable file, written atomically to the index path (SEARCH_INDEX, else <cache>/<NVIM_APPNAME>/search-index.txt).
//   bun scripts/search-index.ts   (the finder passes SEARCH_ROOTS and SEARCH_INDEX)
// What is searchable comes from search-roots.local.json when it exists, else search-roots.json;
// see its _comment. Roots that do not exist are skipped.
import { type Dirent, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const HOME = process.env.HOME!;
const expand = (p: string) => p.replace(/^~/, HOME);
const LOCAL = join(import.meta.dir, "..", "search-roots.local.json");
const cfg = await Bun.file(process.env.SEARCH_ROOTS ?? (existsSync(LOCAL) ? LOCAL : join(import.meta.dir, "..", "search-roots.json"))).json();
const isDir = (p: string) => statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;
const OUT = process.env.SEARCH_INDEX ?? join(HOME, ".cache", process.env.NVIM_APPNAME ?? "nvim", "search-index.txt");

// Exclude entries are folder names (one path component, * as a wildcard). They apply to folders
// only: a file whose own name matches ("build", "tmp") is still indexed.
const excludeRes: RegExp[] = (cfg.excludes ?? []).map(
  (e: string) => new RegExp("^" + e.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$"),
);
const excludedName = (name: string) => excludeRes.some((re) => re.test(name));
// True when any folder on a file's relative path is excluded; the file name itself is not tested.
const inExcludedFolder = (rel: string) => rel.split("/").slice(0, -1).some(excludedName);

// The names a tool lists, NUL-separated so each one arrives as it is on disk (git quotes "café.md" in
// line output), and why it failed when it did.
function names(cmd: string[]): { error: string; files: string[] } {
  const out = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" });
  const error = out.exitCode === 0 ? "" : `(exit ${out.exitCode}): ${out.stderr.toString().trim().split("\n")[0]}`;
  return { error, files: out.stdout.toString().split("\0").filter(Boolean) };
}
// A linked worktree is a copy of a main repo that is indexed itself. Its .git is a file naming a git folder that
// points on to the main one (commondir), or that is gone with the main repo; a submodule's .git is a file too, but its
// git folder is its own.
function linkedWorktree(dir: string, gitPath: string): boolean {
  if (statSync(gitPath).isDirectory()) return false;
  const gitDir = readFileSync(gitPath, "utf8").match(/^gitdir: (.+)$/m)?.[1];
  return !!gitDir && (/\.git\/worktrees\/[^/]+\/?$/.test(gitDir) || existsSync(join(resolve(dir, gitDir), "commondir")));
}

// Files in one project, as paths relative to it.
function projectFiles(dir: string): string[] {
  const gitPath = join(dir, ".git");
  if (existsSync(gitPath)) {
    if (linkedWorktree(dir, gitPath)) return [];
    // Each name comes with its state: "R" for one git still lists but the disk no longer has, and mode 160000 for
    // another repo inside this one (a submodule). An untracked repo inside is a name ending in "/".
    const git = names(["git", "-C", dir, "ls-files", "-z", "-t", "--stage", "--cached", "--deleted", "--others", "--exclude-standard"]);
    if (!git.error) {
      const gone = new Set<string>(), files: string[] = [], repos = new Set<string>();
      for (const entry of git.files) {
        const tab = entry.startsWith("? ") ? 1 : entry.indexOf("\t");
        const name = entry.slice(tab + 1);
        if (entry.startsWith("R ")) gone.add(name);
        else if (name.endsWith("/")) repos.add(name.slice(0, -1));
        else if (entry.startsWith("160000 ", 2)) repos.add(name);
        else if (!entry.startsWith("120000 ", 2) || statSync(join(dir, name), { throwIfNoEntry: false })?.isFile()) files.push(name);
      }
      const inner = [...repos].filter((r) => existsSync(join(dir, r, ".git"))).flatMap((r) => projectFiles(join(dir, r)).map((f) => `${r}/${f}`));
      return files.filter((f) => !gone.has(f)).concat(inner);
    }
    // A .git git will not read (broken or foreign): say so, and index it as a plain folder instead. Its files are all
    // there, so this is a note and not a "failed" line, which the finder shows as missing files.
    console.error(`search-index: git could not list ${dir} ${git.error}; indexed as a plain folder, without its ignore rules`);
  }
  if (HAS_FD) {
    // Only the configured excludes count, as in the walk below: fd's own ignore files are off, and the
    // trailing slash keeps each exclude to folders.
    const skip = (cfg.excludes ?? []).flatMap((e: string) => ["--exclude", e + "/"]);
    const fd = names(["fd", ".", "--type", "f", "--hidden", "--no-ignore", "--print0", ...skip, "--base-directory", dir]);
    if (fd.error) console.error(`search-index: fd failed in ${dir} ${fd.error}`); // reported, never read as "no files"
    return fd.files.map((p) => p.replace(/^\.\//, ""));
  }
  // No fd: a plain walk that skips excluded folders.
  const out: string[] = [];
  const walk = (rel: string) => {
    let entries: Dirent[] = [];
    try { entries = readdirSync(join(dir, rel), { withFileTypes: true }); }
    catch (e) { console.error(`search-index: reading ${join(dir, rel)} failed: ${(e as Error).message}`); }
    for (const e of entries) {
      const r = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory()) { if (!excludedName(e.name)) walk(r); }
      else if (e.isFile()) out.push(r);
    }
  };
  walk("");
  return out;
}
const HAS_FD = Bun.which("fd") !== null;

const projects: string[] = (cfg.projects ?? []).map(expand).filter(isDir);
for (const c of (cfg.containers ?? []).map(expand).filter(isDir)) {
  for (const d of readdirSync(c)) {
    const p = join(c, d);
    if (!excludedName(d) && isDir(p)) projects.push(p);
  }
}
// One entry per real folder: a symlinked or case-insensitive alias (~/Projects and ~/projects
// on macOS) would otherwise list the same files twice.
const real = (p: string) => { try { return realpathSync.native(p); } catch { return p; } };
{
  const seen = new Set<string>();
  const unique = projects.filter((p) => { const r = real(p); if (seen.has(r)) return false; seen.add(r); return true; });
  projects.splice(0, projects.length, ...unique);
}

// Media files are never edited in a text editor. The type comes from the
// standard extension-to-MIME table; SVG is XML text and stays.
const media = (p: string) => /^(image|audio|video|font)\//.test(Bun.file(p).type) && !Bun.file(p).type.includes("+xml");

// One root can sit inside another, so a file is also listed once by its real place.
const paths: string[] = [];
const listed = new Set<string>();
for (const dir of projects) {
  const realDir = real(dir);
  for (const rel of projectFiles(dir)) {
    if (inExcludedFolder(rel) || (!process.env.SEARCH_KEEP_MEDIA && media(rel))) continue;
    const place = join(realDir, rel);
    if (listed.has(place) || rel.includes("\n")) continue; // the index is one path per line
    listed.add(place);
    paths.push(join(dir, rel));
  }
}

mkdirSync(dirname(OUT), { recursive: true });
const work = mkdtempSync(`${OUT}.`); // a folder of its own: two Neovims can rebuild at once (ISC-249, ISC-254)
try {
  await Bun.write(join(work, "index"), paths.join("\n") + "\n");
  renameSync(join(work, "index"), OUT);
} finally { rmSync(work, { recursive: true, force: true }); }
console.error(`search-index: ${paths.length} files from ${projects.length} projects -> ${OUT}`);
