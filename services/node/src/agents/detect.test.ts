import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { executeAgentsDetect, type VersionReader } from "./detect.js";

const services = (versions: Record<string, string | undefined> = {}) => {
  const detected: string[] = [];
  const vendorCli: VersionReader = {
    detect: (executor, options) => {
      detected.push(`${executor}:${String(options.versionOnly)}`);
      const version = versions[executor];
      return Effect.succeed({
        binary:
          version === undefined ? { found: false } : { found: true, version },
      });
    },
  };
  return { detected, value: { profile: "fixture", vendorCli } };
};

const run = (fixture: ReturnType<typeof services>, credential?: Uint8Array) =>
  Effect.runPromise(executeAgentsDetect(fixture.value, credential));

describe("agents.detect", () => {
  it("reports the version of each found harness through the version-only probe", async () => {
    const fixture = services({ ["claude-code"]: "2.1.0" });
    expect(await run(fixture)).toEqual({
      harnesses: [
        { found: true, id: "claude-code", version: "2.1.0" },
        { found: false, id: "codex-cli" },
      ],
      method: "agents.detect",
    });
    expect(fixture.detected.sort()).toEqual([
      "claude-code:true",
      "codex-cli:true",
    ]);
  });

  it("reports every harness as not found on a Node without the vendor CLI service", async () => {
    const result = await Effect.runPromise(
      executeAgentsDetect({ profile: "fixture" }),
    );
    expect(result.harnesses).toEqual([
      { found: false, id: "claude-code" },
      { found: false, id: "codex-cli" },
    ]);
  });

  it("never carries a binary path or an account field", async () => {
    const fixture = services({ ["claude-code"]: "2.1.0" });
    const text = JSON.stringify(await run(fixture));
    expect(text).not.toContain("/private");
    expect(text).not.toMatch(/auth|account|endpoint|path/u);
  });

  it("refuses an attached Session before any child process runs", async () => {
    const fixture = services();
    await expect(run(fixture, new Uint8Array([1]))).rejects.toMatchObject({
      code: "authentication_failed",
    });
    expect(fixture.detected).toEqual([]);
  });
});
