import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import type { ProjectRequest } from "../../preview-shell/project-settings";
import {
  failedWith,
  fakePage,
  type Sent,
  succeeded,
} from "../../testing/fake-page";

import { previewProjectChange } from "./commands";
import { projectChangeReceipt } from "./reviews";

const PROJECT_ID = `project_${"a".repeat(32)}`;
/** `project.instructions.show` before the first write: the Node answers null. */
const NEVER_WRITTEN = JSON.parse("null") as null;

const payloadOf = (sent: Sent): object => {
  const payload: unknown = Reflect.get(JSON.parse(sent.body), "payload");
  if (typeof payload !== "object" || payload === null)
    throw new Error("The page sent no payload.");
  return payload;
};
const methodOf = (sent: Sent) => String(Reflect.get(payloadOf(sent), "method"));

/** A Node that answers the reads and refuses the preview, so the test reads what the page asked. */
const asked = async (request: ProjectRequest, instructions: null | object) => {
  const page = fakePage((sent) => {
    switch (methodOf(sent)) {
      case "project.instructions.show":
        return succeeded(sent, {
          instructions,
          method: "project.instructions.show",
          projectId: PROJECT_ID,
        });
      case "project.knowledge.list":
        return succeeded(sent, {
          fileCount: 1,
          files: [
            {
              bytes: 12,
              path: "brand/voice.md",
              sha256: `sha256:${"b".repeat(64)}`,
              updatedAt: "2026-11-26T08:00:00.000Z",
            },
          ],
          inContext: true,
          method: "project.knowledge.list",
          projectId: PROJECT_ID,
          revision: "7",
          totalBytes: 12,
        });
      default:
        return failedWith(sent, {
          code: "storage_conflict",
          message: "Stop here.",
        });
    }
  });
  const failure = await Effect.runPromise(
    previewProjectChange(request).pipe(
      Effect.flip,
      Effect.provide(Layer.succeed(Connection, makeConnection(page.platform))),
    ),
  );
  const change = page.sent[1];
  if (change === undefined) throw new Error("The page sent no change.");
  return {
    failure,
    method: methodOf(change),
    parameters: Reflect.get(payloadOf(change), "parameters"),
  };
};

describe("Project changes", () => {
  it("previews new instructions at revision 0 before the first write", async () => {
    const { failure, method, parameters } = await asked(
      { kind: "instructions", projectId: PROJECT_ID, text: "Be brief." },
      NEVER_WRITTEN,
    );
    expect(method).toBe("project.instructions.change.preview");
    expect(parameters).toMatchObject({
      expectedRevision: "0",
      projectId: PROJECT_ID,
      text: "Be brief.",
    });
    expect(failure.text).toBe("Stop here.");
  });

  it("previews a removal at the revision the Node lists now", async () => {
    const { method, parameters } = await asked(
      { kind: "remove-file", path: "brand/voice.md", projectId: PROJECT_ID },
      NEVER_WRITTEN,
    );
    expect(method).toBe("project.knowledge.remove.preview");
    expect(parameters).toMatchObject({
      expectedRevision: "7",
      paths: ["brand/voice.md"],
    });
  });

  it("quotes the Node's receipt", () => {
    expect(
      projectChangeReceipt({
        delivery: "new",
        method: "project.knowledge.remove.confirm",
        receipt: { receiptId: "receipt_one" },
        revision: "8",
      }),
    ).toBe("File removed at revision 8. Receipt receipt_one.");
  });
});
