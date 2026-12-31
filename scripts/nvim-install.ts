// Installs the upstream Neovim release pinned in neovim.json (ISC-143, ISC-144).
//   bun scripts/nvim-install.ts            install the pin (no-op when it is already current)
//   bun scripts/nvim-install.ts --check    pin, installed and latest upstream versions, or a foreign ~/.local/bin/nvim (exit 1); changes nothing
//   bun scripts/nvim-install.ts --latest   install the latest stable release, then move the pin to it
//   bun scripts/nvim-install.ts --file <tarball>   install the pin from a local copy (still checksum-verified)
// Layout: ~/.local/opt/neovim/v<version>/ (one folder per release), ~/.local/opt/neovim/current -> that
// folder, ~/.local/bin/nvim -> current/bin/nvim. Rolling back is pointing `current` at an older folder.
// Prints one JSON line. Exit 0 ok, 1 refused or failed, 2 usage.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { moveAside } from "./aside";

class InvariantViolation extends Error {}
function invariant(cond: unknown, msg: string): asserts cond { if (!cond) throw new InvariantViolation(msg); }

// neovim.json pins one version with one tarball per OS and CPU. A Mac's key is its process.arch (arm64 for
// Apple silicon, x64 for Intel); any other OS is keyed <process.platform>-<process.arch> (linux-x64,
// linux-arm64), so the same pin installs on all of them.
type Asset = { asset: string; sha256: string };
type Pin = { version: string; assets: Record<string, Asset>; source: string };
const ROOT = join(import.meta.dir, "..");
const PIN_FILE = join(ROOT, "neovim.json");
// The release asset names a file inside OPT and the download URL, so it is one plain file name:
// nvim-<os>-<arch>.tar.gz, no slashes, no dot segments.
const ASSET = /^nvim-[a-z0-9]+(?:-[a-z0-9_]+)*\.tar\.gz$/;
const OPT = process.env.ULVIM_NVIM_OPT ?? join(homedir(), ".local/opt/neovim");
const BIN = process.env.ULVIM_NVIM_BIN ?? join(homedir(), ".local/bin");
const API = "https://api.github.com/repos/neovim/neovim/releases";

// Every way out prints one line, and names whatever this run moved out of its way.
const kept: string[] = [];
const out = (o: object, code = 0): never => { console.log(JSON.stringify(kept.length ? { ...o, kept } : o)); process.exit(code); };
const readPin = (): Pin => JSON.parse(readFileSync(PIN_FILE, "utf8"));
const OS = process.env.ULVIM_OS ?? process.platform;
const CPU = process.env.ULVIM_NVIM_ARCH ?? process.arch;
const ARCH = OS === "darwin" ? CPU : `${OS}-${CPU}`;
function assetFor(pin: Pin): Asset {
  const a = pin.assets?.[ARCH];
  invariant(a, `neovim.json pins no tarball for this CPU (${ARCH}); it has: ${Object.keys(pin.assets ?? {}).join(", ")}`);
  return a;
}
const versionOf = (nvim: string) => {
  if (!existsSync(nvim)) return null;
  try {
    const p = Bun.spawnSync([nvim, "--version"]);
    return p.stdout.toString().match(/^NVIM v(\S+)/)?.[1] ?? null;
  } catch { return null; } // a directory, or a file that cannot run, is not a Neovim
};
async function latest(): Promise<Pin> {
  const r = await fetch(`${API}/latest`, { headers: { Accept: "application/vnd.github+json" } });
  invariant(r.ok, `GitHub latest release: HTTP ${r.status}`);
  const j = await r.json() as { tag_name: string; prerelease: boolean; html_url: string; assets: { name: string; digest?: string }[] };
  invariant(!j.prerelease && /^v\d+\.\d+\.\d+$/.test(j.tag_name), `not a stable release: ${j.tag_name}`);
  const assets: Record<string, Asset> = {};
  for (const [arch, { asset }] of Object.entries(readPin().assets ?? {})) {
    invariant(typeof asset === "string" && ASSET.test(asset), `neovim.json asset is not a release tarball name: ${JSON.stringify(asset)}`);
    const digest = j.assets.find((x) => x.name === asset)?.digest;
    invariant(digest?.startsWith("sha256:"), `release ${j.tag_name} has no sha256 digest for ${asset}`);
    assets[arch] = { asset, sha256: digest.slice(7) };
  }
  invariant(Object.keys(assets).length > 0, "neovim.json pins no assets");
  return { version: j.tag_name.slice(1), assets, source: j.html_url };
}
// Moves what is in the way into a new folder beside it, which no other run can have, so no backup replaces another.
function keep(path: string) {
  const to = join(mkdtempSync(path + ".bak-"), basename(path));
  renameSync(path, to);
  kept.push(to);
}
const sha256 = (buf: Uint8Array) => createHash("sha256").update(buf).digest("hex");

// The only two links this installer makes: `current` to a release folder, and the launcher through `current`. A link that
// says anything else, one to the person's own build in OPT or one that takes another way there, is theirs.
const RELEASE = /^v\d+\.\d+\.\d+$/, LAUNCHER = /^current\/bin\/nvim$/;
function isOurs(link: string, shape: RegExp): boolean {
  const to = readlinkSync(link); // as written, never worked out
  return [OPT, follow(OPT).end].some((opt) => to.startsWith(opt + "/") && shape.test(to.slice(opt.length + 1)));
}

// Points `link` at `target`. Only a link of ours is replaced; anything else there is kept first (ISC-254).
function swapLink(link: string, target: string, shape: RegExp) {
  mkdirSync(dirname(link), { recursive: true });
  const there = lstatSync(link, { throwIfNoEntry: false });
  if (there && !(there.isSymbolicLink() && isOurs(link, shape))) keep(link);
  const work = mkdtempSync(join(dirname(link), ".link-")); // a folder of its own, so no name in it is anyone else's (ISC-254)
  try {
    symlinkSync(target, join(work, "link"));
    renameSync(join(work, "link"), link); // atomic replace: nvim is never missing mid-switch
  } finally { rmSync(work, { recursive: true, force: true }); }
}

// Follows a path one link at a time, folder links included, as the system does: where it ends, and every link
// it crossed. Past a missing name the walk goes on by name, so a dangling link still ends somewhere.
function follow(path: string): { end: string; links: string[] } {
  const links: string[] = [];
  let at = "/";
  let rest = resolve(path).split("/");
  while (rest.length) {
    const name = rest.shift()!;
    if (name === "" || name === ".") continue;
    if (name === "..") { at = dirname(at); continue; }
    const next = join(at, name);
    let target: string | null = null;
    try { if (lstatSync(next).isSymbolicLink()) target = readlinkSync(next); }
    catch (e) { if ((e as { code?: string }).code !== "ENOENT") throw e; }
    if (target === null) { at = next; continue; }
    links.push(next);
    if (links.length > 40) throw Object.assign(new Error("too many links"), { code: "ELOOP" });
    rest = [...target.split("/"), ...rest];
    if (target.startsWith("/")) at = "/";
  }
  return { end: at, links };
}

// ~/.local/bin/nvim is replaced only when it is absent or already the link we make. Anything else is the
// person's own nvim: the installer refuses before it runs, downloads, unpacks or writes anything.
function foreignNvim(nvimBin: string): string | null {
  let st: ReturnType<typeof lstatSync>;
  try { st = lstatSync(nvimBin); } catch (e) {
    const code = (e as { code?: string }).code;
    return code === "ENOENT" ? null : `unreadable (${code})`;
  }
  if (st.isDirectory()) return "a directory";
  if (!st.isSymbolicLink()) return "a file, not a link";
  // Ours never leaves OPT: it ends inside, and every link on the way sits inside too, apart from the launcher
  // itself and any link in the paths of the two folders (a linked home). One that ends at nothing inside OPT
  // is ours with its release gone; one that cannot be followed (a loop, no permission) is refused.
  try {
    const opt = follow(OPT), bin = follow(dirname(nvimBin)), nvim = follow(nvimBin);
    const inside = (p: string) => p.startsWith(opt.end + "/");
    const known = new Set([...opt.links, ...bin.links, join(bin.end, basename(nvimBin))]);
    const out = nvim.links.find((l) => !known.has(l) && !inside(l));
    if (out) return `a link that passes through ${out}`;
    if (!inside(nvim.end)) return `a link that ends at ${nvim.end}`;
    return isOurs(nvimBin, LAUNCHER) ? null : `a link to ${readlinkSync(nvimBin)}`;
  } catch (e) { return `a link that cannot be resolved (${(e as { code?: string }).code})`; }
}
function refuseForeign(nvimBin: string, more: object = {}) {
  const foreign = foreignNvim(nvimBin);
  if (foreign) out({ ok: false, refused: "existing nvim", path: nvimBin, detail: `${nvimBin} is ${foreign}; this installer did not make it`, next: `ask the person, then move it aside (${moveAside(nvimBin)}) and rerun`, ...more, foreign }, 1);
}

// onInstalled runs once the pinned release is in place and verified, before the success line (--latest moves the pin there).
async function install(pin: Pin, file?: string, onInstalled?: () => void) {
  const { asset, sha256: want } = assetFor(pin);
  invariant(/^\d+\.\d+\.\d+$/.test(pin.version) && /^[0-9a-f]{64}$/.test(want), "neovim.json is malformed");
  invariant(typeof asset === "string" && ASSET.test(asset), `neovim.json asset is not a release tarball name: ${JSON.stringify(asset)}`);
  const dest = join(OPT, `v${pin.version}`);
  const nvimBin = join(BIN, "nvim");
  refuseForeign(nvimBin);
  if (!file && versionOf(join(dest, "bin/nvim")) === pin.version && existsSync(nvimBin) && versionOf(nvimBin) === pin.version) {
    onInstalled?.();
    return out({ ok: true, changed: false, version: pin.version, path: dest });
  }
  let bytes: Uint8Array;
  if (file) bytes = new Uint8Array(readFileSync(file));
  else {
    const url = `https://github.com/neovim/neovim/releases/download/v${pin.version}/${asset}`;
    const r = await fetch(url);
    invariant(r.ok, `download ${url}: HTTP ${r.status}`);
    bytes = new Uint8Array(await r.arrayBuffer());
  }
  const got = sha256(bytes);
  if (got !== want) return out({ ok: false, refused: "sha256 mismatch", asset, want, got }, 1);
  mkdirSync(OPT, { recursive: true });
  const work = mkdtempSync(join(OPT, ".install-"));
  try {
    writeFileSync(join(work, asset), bytes);
    const x = Bun.spawnSync(["tar", "-xzf", join(work, asset), "-C", work]);
    invariant(x.exitCode === 0, "tar failed: " + x.stderr.toString());
    const unpacked = join(work, asset.replace(/\.tar\.gz$/, ""));
    invariant(versionOf(join(unpacked, "bin/nvim")) === pin.version, `tarball nvim is not v${pin.version}`);
    if (lstatSync(dest, { throwIfNoEntry: false })) keep(dest); // not proven ours
    renameSync(unpacked, dest);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  invariant(versionOf(join(dest, "bin/nvim")) === pin.version, "installed nvim does not run");
  swapLink(join(OPT, "current"), dest, RELEASE);
  swapLink(nvimBin, join(OPT, "current/bin/nvim"), LAUNCHER);
  invariant(versionOf(nvimBin) === pin.version, `${nvimBin} is not v${pin.version} after install`);
  onInstalled?.();
  out({ ok: true, changed: true, version: pin.version, path: dest });
}

const args = process.argv.slice(2);
try {
  if (args[0] === "--check") {
    const pin = readPin();
    const current = existsSync(join(OPT, "current")) && lstatSync(join(OPT, "current")).isSymbolicLink() ? readlinkSync(join(OPT, "current")) : null;
    refuseForeign(join(BIN, "nvim"), { pin: pin.version, installed: null }); // before the network call
    const up = await latest().catch((e) => ({ version: null, error: String(e.message ?? e) }));
    out({ ok: true, pin: pin.version, installed: versionOf(join(BIN, "nvim")), current, latest: up.version, update_available: !!up.version && up.version !== pin.version });
  } else if (args[0] === "--latest") {
    refuseForeign(join(BIN, "nvim")); // before the network call and before the pin file changes
    // The pin moves only after the new release is installed and verified (ISC-217).
    const pin = await latest();
    await install(pin, undefined, () => writeFileSync(PIN_FILE, JSON.stringify(pin, null, 2) + "\n"));
  } else if (args[0] === "--file") {
    if (!args[1]) out({ ok: false, error: "usage: --file <tarball>" }, 2);
    await install(readPin(), args[1]);
  } else if (args.length === 0) {
    await install(readPin());
  } else out({ ok: false, error: "usage: [--check | --latest | --file <tarball>]" }, 2);
} catch (e) {
  out({ ok: false, error: String((e as Error).message ?? e) }, 1);
}
