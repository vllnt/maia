import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { executeAgentsDetect, type VersionReader } from "./detect.js";
import type { SkillsListService, SkillsReading } from "./skills-list.js";

type Spy = {
  readonly detected: string[];
  listed: number;
};

const services = (
  options: {
    readonly skills?: SkillsReading;
    readonly versions?: Record<string, string | undefined>;
  } = {},
) => {
  const spy: Spy = { detected: [], listed: 0 };
  const vendorCli: VersionReader = {
    detect: (executor, detectOptions) => {
      spy.detected.push(`${executor}:${String(detectOptions.versionOnly)}`);
      const version = options.versions?.[executor];
      return Effect.succeed({
        binary:
          version === undefined ? { found: false } : { found: true, version },
      });
    },
  };
  const skillsList: SkillsListService = {
    list: () => {
      spy.listed += 1;
      return Effect.succeed(options.skills ?? { folders: [], status: "ok" });
    },
  };
  return { spy, value: { profile: "fixture", skillsList, vendorCli } };
};

const run = (fixture: ReturnType<typeof services>, credential?: Uint8Array) =>
  Effect.runPromise(executeAgentsDetect(fixture.value, credential));

describe("agents.detect", () => {
  it("reports versions and user folders per harness", async () => {
    const fixture = services({
      skills: {
        folders: [
          { harness: "claude-code", path: "~/.claude/skills" },
          { harness: "codex-cli", path: "~/.codex/skills" },
        ],
        status: "ok",
      },
      versions: { ["claude-code"]: "2.1.0" },
    });
    expect(await run(fixture)).toEqual({
      harnesses: [
        {
          folders: [{ path: "~/.claude/skills", scope: "user" }],
          found: true,
          id: "claude-code",
          version: "2.1.0",
        },
        {
          folders: [{ path: "~/.codex/skills", scope: "user" }],
          found: false,
          id: "codex-cli",
        },
      ],
      method: "agents.detect",
      scopes: { user: { status: "ok" } },
    });
    expect(fixture.spy.detected.sort()).toEqual([
      "claude-code:true",
      "codex-cli:true",
    ]);
    expect(fixture.spy.listed).toBe(1);
  });

  it("keeps harnesses when the Skills listing is unavailable", async () => {
    const fixture = services({
      skills: { reason: "failed", status: "unavailable" },
      versions: { ["claude-code"]: "2.1.0" },
    });
    const result = await run(fixture);
    expect(result.scopes.user).toEqual({
      reason: "failed",
      status: "unavailable",
    });
    expect(result.harnesses[0]).toMatchObject({ folders: [], found: true });
  });

  it("carries the shared folder a read-denial refusal names", async () => {
    const refusal = {
      folder: "/var/tmp",
      reason: "read_denial_shared_ancestor",
      status: "unavailable",
    } as const;
    const result = await run(services({ skills: refusal }));
    expect(result.scopes.user).toEqual(refusal);
  });

  it("reads a Node without the listing service as failed", async () => {
    const { vendorCli } = services().value;
    const result = await Effect.runPromise(
      executeAgentsDetect({ profile: "fixture", vendorCli }),
    );
    expect(result.scopes.user).toEqual({
      reason: "failed",
      status: "unavailable",
    });
  });

  it("never carries a binary path, a Skill name or an account field", async () => {
    const fixture = services({ versions: { ["claude-code"]: "2.1.0" } });
    const text = JSON.stringify(await run(fixture));
    expect(text).not.toContain("/private");
    expect(text).not.toMatch(/auth|account|endpoint|path":"\//u);
  });

  it("refuses an attached Session before any child process or read runs", async () => {
    const fixture = services();
    await expect(run(fixture, new Uint8Array([1]))).rejects.toMatchObject({
      code: "authentication_failed",
    });
    expect(fixture.spy.detected).toEqual([]);
    expect(fixture.spy.listed).toBe(0);
  });
});
