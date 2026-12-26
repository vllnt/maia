import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { makeExecutorRegistry } from "../../harness/registry/index.js";
import { testRegistration } from "../../testing/fake-runtimes/index.js";

import { executeSessionCommandRequest } from "./requests.js";
import { bound, fail, makeNode, run, runtime } from "./testing/session-node.js";

describe("session commands", () => {
  it("refuses a command that changes what Maia owns, naming no operation", async () => {
    const node = makeNode();

    const failures = await Promise.all(
      ["login", "cd"].map((command) =>
        fail(
          executeSessionCommandRequest(node.services, {
            method: "session.command.send",
            parameters: bound(command),
          }),
        ),
      ),
    );

    expect(failures).toMatchObject([
      {
        code: "session_command_refused",
        message: "/login is refused: it changes login, which Maia owns.",
      },
      {
        code: "session_command_refused",
        message:
          "/cd is refused: it changes working directory, which Maia owns.",
      },
    ]);
    expect(node.sent).toEqual([]);
  });

  it("sends a read-only command as the next turn with that turn's receipt", async () => {
    const node = makeNode();

    const sent = await run(
      executeSessionCommandRequest(node.services, {
        method: "session.command.send",
        parameters: bound("status", "since noon"),
      }),
    );

    expect(sent).toMatchObject({
      class: "read-only",
      outcome: "sent",
      receipt: { commandId: "command_status", method: "turn.send" },
    });
    expect(node.sent).toEqual(["/status since noon"]);
  });

  it("returns a mutating command's preview, never a receipt, until a person confirms it", async () => {
    const node = makeNode();

    const previewed = await run(
      executeSessionCommandRequest(node.services, {
        method: "session.command.send",
        parameters: bound("compact"),
      }),
    );
    expect(previewed).toMatchObject({
      class: "mutating",
      method: "session.command.send",
      outcome: "preview",
    });
    expect(previewed).not.toHaveProperty("receipt");
    expect(node.sent).toEqual([]);

    const { inputDigest, proof, validUntil } = previewed as {
      readonly inputDigest: string;
      readonly proof: string;
      readonly validUntil: string;
    };
    const confirmed = await run(
      executeSessionCommandRequest(node.services, {
        method: "session.command.confirm",
        parameters: { ...bound("compact"), inputDigest, proof, validUntil },
      }),
    );

    expect(confirmed).toMatchObject({
      class: "mutating",
      method: "session.command.confirm",
      receipt: { commandId: "command_compact" },
    });
    expect(node.sent).toEqual(["/compact"]);
  });

  it("refuses a confirmation for a command whose class changed since its preview", async () => {
    const node = makeNode();
    const preview = await run(
      executeSessionCommandRequest(node.services, {
        method: "session.command.preview",
        parameters: bound("status"),
      }),
    );
    expect(preview).toMatchObject({ class: "read-only" });
    // The same Node, its preview seal and its Session, with `status` now declared mutating.
    const reclassed = Effect.runSync(
      makeExecutorRegistry([
        {
          ...testRegistration("test-commands", runtime),
          commands: {
            commands: [{ class: "mutating", name: "status" }],
            from: "1.2.0",
            transport: "test",
          },
        },
      ]),
    );

    const failure = await fail(
      executeSessionCommandRequest(
        { ...node.services, executors: reclassed },
        {
          method: "session.command.confirm",
          parameters: { ...bound("status"), ...pickSealed(preview) },
        },
      ),
    );

    expect([failure.code, failure.message]).toEqual([
      "storage_conflict",
      "The command confirmation no longer matches its preview.",
    ]);
    expect(node.sent).toEqual([]);
  });
});

const pickSealed = (preview: unknown) => {
  const { inputDigest, proof, validUntil } = preview as {
    readonly inputDigest: string;
    readonly proof: string;
    readonly validUntil: string;
  };
  return { inputDigest, proof, validUntil };
};
