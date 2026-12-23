import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { NativeProcessHostArtifactExpectation } from "../artifact/index.js";
import { PROCESS_HOST_PROTOCOL_VERSION } from "../protocol/index.js";

import { LandlockAbi, landlockAbiLayer } from "./landlock-abi.js";

const BUILD_SCRIPT = fileURLToPath(
  new URL(
    "../../../../../../scripts/build-linux-process-host.mjs",
    import.meta.url,
  ),
);
const HELPER = "maia-process-host-linux-x64";
const BUILD_TIMEOUT_MILLISECONDS = 120_000;
const SCOPED_ABI = 6;
const BUILD_TOOLS = ["/usr/bin/cc", "/usr/bin/git"] as const;

const runs = (tool: string): boolean => {
  try {
    execFileSync(tool, ["--version"], { env: {}, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

const canBuild =
  process.platform === "linux" &&
  process.arch === "x64" &&
  BUILD_TOOLS.every(runs);
const describeLinux = canBuild ? describe : describe.skip;

describeLinux("the Linux helper's Landlock ABI probe", () => {
  let root = "";
  let expectation: NativeProcessHostArtifactExpectation;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "maia-landlock-abi-"));
    const output = join(root, HELPER);
    await promisify(execFile)(process.execPath, [
      BUILD_SCRIPT,
      "--output",
      output,
    ]);
    expectation = {
      basename: HELPER,
      nodeExecutablePath: join(root, "maia-node"),
      protocolVersion: PROCESS_HOST_PROTOCOL_VERSION,
      sha256: createHash("sha256")
        .update(await readFile(output))
        .digest("hex"),
      targetTriple: "linux-x64",
    };
  }, BUILD_TIMEOUT_MILLISECONDS);

  afterAll(async () => {
    await rm(root, { force: true, recursive: true });
  });

  it("reports what the helper prints for this kernel", async () => {
    const printed = Number(
      execFileSync(join(root, HELPER), ["--landlock-abi"], { env: {} }),
    );
    const state = await Effect.runPromise(
      LandlockAbi.use((service) => service.state).pipe(
        Effect.provide(landlockAbiLayer(expectation)),
      ),
    );

    expect(Number.isInteger(printed)).toBe(true);
    expect(state).toBe(
      printed >= SCOPED_ABI ? "scoped" : "landlock_scoped_unavailable",
    );
  });

  it("fails closed when the helper is not the expected artifact", async () => {
    const state = await Effect.runPromise(
      LandlockAbi.use((service) => service.state).pipe(
        Effect.provide(
          landlockAbiLayer({ ...expectation, sha256: "0".repeat(64) }),
        ),
      ),
    );

    expect(state).toBe("landlock_scoped_unavailable");
  });
});
