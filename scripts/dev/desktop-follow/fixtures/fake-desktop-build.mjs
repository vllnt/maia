import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";

import { FAKE_APP } from "./fixture-repo.mjs";

/**
 * Stands in for the Desktop build in tests and in the acceptance `--fake`
 * mode: run in the build worktree, it writes a small executable that reports
 * ready like the real app, or hangs, as `apps/client/boot-mode.txt` says.
 */

/** @param {string} name */
const setting = (name) =>
  readFileSync(join("apps/client", name), "utf8").trim();

/** @param {string} name */
const identity = (name) => process.env[name] ?? "unknown";

/** @param {Readonly<{ commit: string; mode: string; screen: string; tree: string }>} build */
const artifact = (build) => `#!${process.execPath}
"use strict";
const { renameSync, writeFileSync } = require("node:fs");
const build = ${JSON.stringify(build)};
const ready = () => {
  const file = process.env.MAIA_DESKTOP_READY_FILE;
  if (file === undefined) return;
  const temporary = file + ".tmp";
  const record = { commit: build.commit, pid: process.pid, readyAt: Date.now(), tree: build.tree };
  writeFileSync(temporary, JSON.stringify(record));
  renameSync(temporary, file);
};
if (build.mode === "ok") setTimeout(ready, 100);
process.on("SIGTERM", () => process.exit(0));
console.log("screen: " + build.screen);
setInterval(() => {}, 60000);
`;

mkdirSync(dirname(FAKE_APP), { recursive: true });
writeFileSync(
  FAKE_APP,
  artifact({
    commit: identity("MAIA_DESKTOP_BUILD_COMMIT"),
    mode: setting("boot-mode.txt"),
    screen: setting("screen.txt"),
    tree: identity("MAIA_DESKTOP_BUILD_TREE"),
  }),
);
chmodSync(FAKE_APP, 0o755);
