import { symlink } from "node:fs/promises";
import { join } from "node:path";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { platformLayer } from "../../testing/host.js";

import { readAgentPackage } from "./agent-package.js";
import { makeRelease, useReleaseStages } from "./testing/release-stage.js";

useReleaseStages();

describe("release artifacts", () => {
  it("refuses a worker package that holds a symbolic link", async () => {
    const root = await makeRelease();
    const agent = join(root, "node_modules", "@maiaos", "agent");
    await symlink("/etc/hosts", join(agent, "dist", "linked"));
    const error = await Effect.runPromise(
      readAgentPackage(join(root, "maia-node.mjs")).pipe(
        Effect.flip,
        Effect.provide(platformLayer),
      ),
    );
    expect(error.message).toContain("holds a symbolic link");
  });
});
