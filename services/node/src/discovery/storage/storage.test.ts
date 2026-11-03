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

const reissue = (previewId: string, replacedDigest = "none") =>
  harness.database.reissueDiscoveryPreview({
    actorId: "actor_local_user",
    commandId: "command_overlap",
    kind: "adopt",
    previewId,
    replacedDigest,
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
    const reused = await Effect.runPromise(
      Effect.flip(store("command_a", `adopt_${"b".repeat(43)}`, later)),
    );
    expect(reused.code).toBe("storage_conflict");
  });

  it("lets only the first of two overlapping replays move a preview", async () => {
    const later = new Date(Date.now() + 60_000).toISOString();
    await Effect.runPromise(
      store("command_overlap", `adopt_${"e".repeat(43)}`, later),
    );
    const read = () =>
      Effect.runPromise(
        harness.database.readDiscoveryPreviewByCommand(
          "adopt",
          "command_overlap",
        ),
      );
    const [first, second] = [await read(), await read()];
    await Effect.runPromise(
      reissue(`adopt_${"f".repeat(43)}`, first?.previewDigest),
    );
    const overlapping = await Effect.runPromise(
      Effect.flip(reissue(`adopt_${"g".repeat(43)}`, second?.previewDigest)),
    );
    const confirmable = (previewId: string) =>
      Effect.runPromise(
        harness.database.readDiscoveryPreview("adopt", previewId),
      ).then((stored) => stored !== undefined);

    expect(overlapping).toMatchObject({ code: "storage_conflict" });
    expect(
      await Promise.all(
        ["f", "g"].map((letter) => confirmable(`adopt_${letter.repeat(43)}`)),
      ),
    ).toEqual([true, false]);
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
      harness.register({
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
    const target = await Effect.runPromise(
      harness.database.readAdoptionTarget(registered.workspace.id),
    );
    expect(target).toEqual({
      checkoutPath: harness.repository,
      gitCommonDirectory: `${harness.repository}/.git`,
      managerTitle: expect.any(Function),
      projectId: registered.project.id,
      workspaceId: registered.workspace.id,
    });
    expect(target?.managerTitle("ana")).toBe("App · ana");
  });
});
