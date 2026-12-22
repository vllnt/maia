import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem } from "effect";
import { describe, expect, it } from "vitest";

import { MAIA_WORKER_SKILL } from "../../../worker-skill/index.js";

import { CLAUDE_WORKER_SKILL, claudeWorkerPlugin } from "./plugin.js";

describe("Claude worker Skill plugin", () => {
  it("holds the Skill whose digest the preparation names, and no plugin for another digest", async () => {
    const root = await mkdtemp(join(tmpdir(), "maia-claude-skill-"));
    const plugin = (digest: string) =>
      Effect.runPromise(
        FileSystem.FileSystem.pipe(
          Effect.flatMap((files) =>
            claudeWorkerPlugin(
              files,
              { skills: [{ digest, name: MAIA_WORKER_SKILL.name }] },
              { host: false, nodePrivateRoot: root, sessionId: "session_a" },
            ),
          ),
          Effect.provide(NodeFileSystem.layer),
        ),
      );
    try {
      const injected = await plugin(MAIA_WORKER_SKILL.digest);
      expect(injected?.skills).toEqual([CLAUDE_WORKER_SKILL]);
      const received = await readFile(
        join(injected?.directory ?? "", "skills", "maia-worker", "SKILL.md"),
      );
      expect(createHash("sha256").update(received).digest("hex")).toBe(
        MAIA_WORKER_SKILL.digest,
      );
      await expect(plugin("0".repeat(64))).resolves.toBeUndefined();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
});
