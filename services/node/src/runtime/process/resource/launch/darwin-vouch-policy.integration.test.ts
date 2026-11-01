import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

const roots: string[] = [];
afterEach(() => {
  roots.splice(0).forEach((root) => {
    rmSync(root, { force: true, recursive: true });
  });
});

/**
 * Three ways to change an executable the Node vouched for without a timestamp
 * moving: a write open while it runs, a writer held across the exec, and a
 * shared writable mapping held across the exec. Each prints the errno name.
 */
const PROBE = `
import errno, mmap, os, subprocess, sys, time
path = sys.argv[1]
def name(error): return errno.errorcode.get(error.errno, str(error.errno))
child = subprocess.Popen([path, "-e", "setTimeout(() => {}, 3000)"])
time.sleep(0.5)
try:
    os.close(os.open(path, os.O_WRONLY)); print("running-write-open ok")
except OSError as error: print("running-write-open", name(error))
child.kill(); child.wait()
fd = os.open(path, os.O_RDWR)
try:
    subprocess.run([path, "-e", "0"], check=True); print("held-writer-exec ok")
except OSError as error: print("held-writer-exec", name(error))
mapping = mmap.mmap(fd, 0, flags=mmap.MAP_SHARED, prot=mmap.PROT_READ | mmap.PROT_WRITE)
os.close(fd)
try:
    subprocess.run([path, "-e", "0"], check=True); print("held-mapping-exec ok")
except OSError as error: print("held-mapping-exec", name(error))
`;

const linuxOnly = process.platform === "linux" ? describe : describe.skip;

linuxOnly("a running Node binary", () => {
  it("refuses a write open, a held writer and a held writable mapping", () => {
    const root = mkdtempSync(join(tmpdir(), "maia-running-node-"));
    roots.push(root);
    const copy = join(root, "node");
    copyFileSync(process.execPath, copy);
    const output = execFileSync(
      "python3",
      ["-I", "-S", "-B", "-c", PROBE, copy],
      {
        encoding: "utf8",
        timeout: 60_000,
      },
    );
    // The skip in the interpreter vouch relies on every line being ETXTBSY; a kernel that allows one removes the skip.
    expect(output.trim().split("\n")).toEqual([
      "running-write-open ETXTBSY",
      "held-writer-exec ETXTBSY",
      "held-mapping-exec ETXTBSY",
    ]);
  }, 90_000);
});
