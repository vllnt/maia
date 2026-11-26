import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { admitRequest } from "./parse.js";

const envelope = (method: string, parameters: object) => ({
  kind: "request",
  messageId: "request_parse",
  payload: { method, parameters },
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

describe("Node API request admission", () => {
  it("refuses the removed session.spawn as a frame no operation matches (D-338)", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const refused = yield* admitRequest(
          envelope("session.spawn", {
            commandId: "command_spawn",
            expectedRevision: "0",
            harness: "pi",
            parentSessionId: "session_parent",
            workspaceId: "workspace_01",
          }),
          [MAIA_PROTOCOL_VERSION],
        ).pipe(Effect.flip);
        expect(refused.code).toBe("frame_invalid");
        const admitted = yield* admitRequest(envelope("node.status", {}), [
          MAIA_PROTOCOL_VERSION,
        ]);
        expect(admitted.request.payload.method).toBe("node.status");
      }),
    ));
});
