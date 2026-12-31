// The environment for every git command that builds a throwaway repo: none of the caller's GIT_ variables, which can point
// git at another repo, and none of their settings, hooks or templates, which can put their files in it. Nor does git look
// for a repo above the temporary folder (ISC-254).
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";

export const GIT_ENV: Record<string, string | undefined> = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TEMPLATE_DIR: "",
  GIT_CEILING_DIRECTORIES: `${tmpdir()}:${realpathSync(tmpdir())}`,
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@localhost", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@localhost",
};
