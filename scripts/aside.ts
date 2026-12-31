// The command that moves a file or folder out of the installer's way, onto a name nothing uses yet, so it never lands
// on an earlier backup (ISC-239).
import { lstatSync } from "node:fs";

// A path as one shell word, so a pasted command moves the file it names. A leading ~/ is left for the shell to expand.
const word = (p: string) => /^[\w./~+-]+$/.test(p) ? p : `'${p.replace(/'/g, "'\\''")}'`;

// The first of path.bak, path.bak2 and so on that nothing uses.
function freeBackup(path: string): string {
  let n = 1;
  let free = path + ".bak";
  while (lstatSync(free, { throwIfNoEntry: false })) free = `${path}.bak${++n}`;
  return free;
}
// `shown` is how the path is written for the person, from ~ say; `path` is the real one.
export function moveAside(path: string, shown = path): string {
  return `mv -- ${word(shown)} ${word(shown + freeBackup(path).slice(path.length))}`;
}
