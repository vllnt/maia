import { execFile } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

type Ended = { readonly code: number; readonly stdout: string };

/** Runs a file with `cwd` as its folder: no checkout and no node_modules beside it. */
const run = (file: string, cwd: string, argv: string[]): Promise<Ended> =>
  new Promise((resolve) => {
    execFile(
      process.execPath,
      [file, ...argv],
      {
        cwd,
        env: {
          ...process.env,
          ...Object.fromEntries([["MAIA_WEB_STATE", join(cwd, "state")]]),
        },
      },
      (error, stdout) => {
        resolve({ code: error === null ? 0 : Number(error.code ?? 1), stdout });
      },
    );
  });

describe("the serving bundle", () => {
  let folder = "";

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "maia-web-bundle-"));
    await promisify(execFile)(process.execPath, [
      join(import.meta.dirname, "bundle.ts"),
      join(folder, "bin"),
    ]);
  }, 60_000);

  afterAll(async () => {
    await rm(folder, { force: true, recursive: true });
  });

  it("makes two executable programs", async () => {
    const modes = await Promise.all(
      ["maia-web-front", "maia-web-swap"].map(async (name) => {
        const info = await stat(join(folder, "bin", name));
        return info.mode % 0o1000;
      }),
    );
    expect(modes).toStrictEqual([0o755, 0o755]);
  });

  it("runs maia-web-swap away from the checkout", async () => {
    const ended = await run(join(folder, "bin", "maia-web-swap"), folder, [
      "--status",
    ]);
    expect(ended).toStrictEqual({
      code: 0,
      stdout: "version=\ncolor=\nprevious=\n",
    });
  });

  it("runs maia-web-front away from the checkout", async () => {
    const ended = await run(join(folder, "bin", "maia-web-front"), folder, []);
    expect(ended.code).toBe(78);
  });
});
