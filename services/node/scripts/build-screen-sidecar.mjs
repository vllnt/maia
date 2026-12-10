import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { arch, platform } from "node:process";
import { fileURLToPath, URL } from "node:url";

const packageDirectory = fileURLToPath(new URL("../", import.meta.url));
const repositoryRoot = resolve(packageDirectory, "../..");
const extension = platform === "win32" ? ".exe" : "";

/**
 * Compiles the terminal screen sidecar (`crates/maia-screen`) for this
 * machine and places it in `dist/bin` as `maia-screen-<platform>-<arch>`,
 * mode 755: the name the Node looks for beside its bundle. The name comes
 * from the machine that compiled it, so a sidecar cannot ship under another
 * target's name.
 */
const result = spawnSync(
  "cargo",
  ["build", "--release", "--locked", "-p", "maia-screen"],
  { cwd: repositoryRoot, stdio: "inherit" },
);
if (result.status !== 0) {
  throw new Error(
    `cargo build of maia-screen failed with ${String(result.status ?? result.signal ?? result.error)}.`,
  );
}
const output = resolve(
  packageDirectory,
  "dist/bin",
  `maia-screen-${platform}-${arch}${extension}`,
);
mkdirSync(resolve(packageDirectory, "dist/bin"), { recursive: true });
copyFileSync(
  resolve(repositoryRoot, "target/release", `maia-screen${extension}`),
  output,
);
chmodSync(output, 0o755);
