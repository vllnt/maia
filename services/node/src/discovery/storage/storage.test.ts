import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createSystemDefaultConnection,
  type DiscoveryHarness,
  makeDiscoveryHarness,
} from "../testing/harness.js";

let harness: DiscoveryHarness;

const store = (commandId: string, previewId: string, expiresAt: string) =>
  harness.database.storeDiscoveryPreview({
    actorId: "actor_local_user",
    commandId,
    expiresAt,
    kind: "adopt",
    previewId,
    previewJson: JSON.stringify({ commandId }),
  });

beforeAll(async () => {
  harness = await makeDiscoveryHarness();
});

afterAll(async () => {
  await harness.release();
});

describe("discovery storage", () => {
  it("keeps a preview under its digest and refuses a reused command", async () => {
    const later = new Date(Date.now() + 60_000).toISOString();
    await Effect.runPromise(
      store("command_a", `adopt_${"a".repeat(43)}`, later),
    );
    const stored = await Effect.runPromise(
      harness.database.readDiscoveryPreview("adopt", `adopt_${"a".repeat(43)}`),
    );
    expect(stored).toMatchObject({ commandId: "command_a", state: "open" });
    const other = await Effect.runPromise(
      harness.database.readDiscoveryPreview(
        "t3import",
        `adopt_${"a".repeat(43)}`,
      ),
    );
    expect(other).toBeUndefined();
    const reused = await Effect.runPromise(
      Effect.flip(store("command_a", `adopt_${"b".repeat(43)}`, later)),
    );
    expect(reused.code).toBe("storage_conflict");
  });

  it("prunes expired open previews", async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    const later = new Date(Date.now() + 60_000).toISOString();
    await Effect.runPromise(
      store("command_old", `adopt_${"c".repeat(43)}`, past),
    );
    await Effect.runPromise(
      store("command_new", `adopt_${"d".repeat(43)}`, later),
    );
    const expired = await Effect.runPromise(
      harness.database.readDiscoveryPreview("adopt", `adopt_${"c".repeat(43)}`),
    );
    expect(expired).toBeUndefined();
  });

  it("knows Maia's Projects by common directory and its system-default accounts", async () => {
    const registered = await Effect.runPromise(
      harness.services.register({
        commandId: "command_register",
        expectedRevision: "0",
        name: "App",
        rootPath: harness.repository,
      }),
    );
    const knowledge = await Effect.runPromise(
      harness.database.readDiscoveryKnowledge,
    );
    expect([...knowledge.projectsByCommonDirectory]).toEqual([
      [`${harness.repository}/.git`, registered.project.id],
    ]);
    expect(
      await Effect.runPromise(
        harness.database.readSystemDefaultConnection("codex-cli"),
      ),
    ).toBeUndefined();
    const connectionId = await createSystemDefaultConnection(
      harness.database,
      "codex-cli",
    );
    expect(
      await Effect.runPromise(
        harness.database.readSystemDefaultConnection("codex-cli"),
      ),
    ).toEqual({ connectionId, enabled: true });
    expect(
      await Effect.runPromise(
        harness.database.readAdoptionTarget(registered.workspace.id),
      ),
    ).toEqual({
      checkoutPath: harness.repository,
      gitCommonDirectory: `${harness.repository}/.git`,
      projectId: registered.project.id,
      workspaceId: registered.workspace.id,
    });
  });
});
