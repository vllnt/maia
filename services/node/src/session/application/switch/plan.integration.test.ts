import { it } from "@effect/vitest";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { sessionTestRecordedAt } from "../../../testing/database/index.js";
import { executeSessionRequest } from "../../index.js";
import { sendTurnRequest } from "../../turn/application/index.js";

import { makeInPlaceFixture } from "./testing/in-place.js";
import { actorId } from "./testing/node-database.js";

describe("SW1a2 in-place switch, Goal migration, Pi parity and durable fence", () => {
  it.effect(
    "refuses stale expectedRevision, pending approval, queued attachment on unsupported target, bound Agent to Pi, and read-only ACP on worktree",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture({ readOnlyAcp: true });
        const sid = fx.sessionId;
        const codexTarget = {
          connectionId: fx.codexConn,
          executor: EXECUTOR_IDS.codex,
        };

        // 1. Stale expectedRevision fails with storage_conflict.
        const minted = yield* executeSessionRequest(fx.services, {
          method: "session.switch.preview",
          parameters: {
            commandId: "cmd_stale_sw",
            mode: "in-place",
            sessionId: sid,
            target: codexTarget,
          },
        });
        if (minted.method !== "session.switch.preview")
          return yield* Effect.die("Preview expected.");
        yield* executeSessionRequest(fx.services, {
          method: "session.rename",
          parameters: {
            commandId: "cmd_rename_bump",
            expectedRevision: minted.expectedRevision,
            sessionId: sid,
            title: "Moved revision",
          },
        });
        expect(
          (yield* Effect.flip(
            executeSessionRequest(fx.services, {
              method: "session.switch.confirm",
              parameters: {
                commandId: minted.commandId,
                expectedRevision: minted.expectedRevision,
                inputDigest: minted.inputDigest,
                mode: "in-place",
                proof: minted.proof,
                sessionId: minted.sessionId,
                target: minted.target,
                validUntil: minted.validUntil,
              },
            }),
          )).code,
        ).toBe("storage_conflict");

        // 2. Refuse queued turn with attachment when target lacks attachments.
        const { session: s1 } = yield* fx.database.showSession(sid);
        const attTurn = yield* sendTurnRequest(
          fx.services,
          {
            method: "turn.send",
            parameters: {
              commandId: "cmd_att",
              expectedRevision: s1.revision,
              input: { text: "Check image", type: "text" },
              sessionId: sid,
            },
          },
          actorId,
        );
        fx.rawDb
          .prepare(
            `INSERT INTO session_turn_attachments(turn_id, ordinal, session_id, name, media_type, byte_length, sha256, content)
             VALUES (?, 0, ?, 'att.png', 'image/png', 10, ?, ?)`,
          )
          .run(attTurn.turn.id, sid, "a".repeat(64), Buffer.from("0123456789"));
        expect(
          (yield* Effect.flip(
            executeSessionRequest(fx.services, {
              method: "session.switch.preview",
              parameters: {
                commandId: "cmd_att_refuse",
                mode: "in-place",
                sessionId: sid,
                target: codexTarget,
              },
            }),
          )).code,
        ).toBe("command_not_implemented");
        fx.rawDb
          .prepare("DELETE FROM session_turn_attachments WHERE turn_id = ?")
          .run(attTurn.turn.id);
        fx.rawDb
          .prepare("DELETE FROM session_turns WHERE turn_id = ?")
          .run(attTurn.turn.id);

        // 3. Refuse invalid Pi model override at preview (before SQLite CHECK constraint).
        expect(
          (yield* Effect.flip(
            executeSessionRequest(fx.services, {
              method: "session.switch.preview",
              parameters: {
                commandId: "cmd_pi_bad_model",
                mode: "in-place",
                sessionId: sid,
                target: { executor: EXECUTOR_IDS.pi, model: "bad@model" },
              },
            }),
          )).code,
        ).toBe("configuration_invalid");

        // 4. Refuse non-writing ACP target on coding/worktree Session.
        fx.rawDb
          .prepare(
            `INSERT INTO session_worktrees(session_id, source_workspace_id, base_ref, base_revision, branch, copied_paths_json, setup_state, state, created_at, updated_at)
             VALUES (?, 'workspace_01', 'main', '0123456789012345678901234567890123456789', 'maia/test', '[]', 'none', 'active', ?, ?)`,
          )
          .run(sid, sessionTestRecordedAt, sessionTestRecordedAt);
        expect(
          (yield* Effect.flip(
            executeSessionRequest(fx.services, {
              method: "session.switch.preview",
              parameters: {
                commandId: "cmd_acp_ro",
                mode: "in-place",
                sessionId: sid,
                target: codexTarget,
              },
            }),
          )).code,
        ).toBe("command_not_implemented");

        // 5. Preserve unstarted stopped Session state (never reset stopped -> idle) and enforce requireResumeSlot on stopped child Session.
        const stoppedCreate = yield* executeSessionRequest(fx.services, {
          method: "session.create",
          parameters: {
            commandId: "cmd_create_unstarted",
            connectionId: fx.claudeConn,
            executor: EXECUTOR_IDS.claudeCode,
            expectedRevision: "0",
            workspaceId: "workspace_01",
          },
        });
        if (stoppedCreate.method !== "session.create")
          return yield* Effect.die("Create expected.");
        const unstartedId = stoppedCreate.session.id;
        fx.rawDb
          .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
          .run(unstartedId);
        const unstartedPreview = yield* executeSessionRequest(fx.services, {
          method: "session.switch.preview",
          parameters: {
            commandId: "cmd_sw_unstarted",
            mode: "in-place",
            sessionId: unstartedId,
            target: { executor: EXECUTOR_IDS.pi },
          },
        });
        if (unstartedPreview.method !== "session.switch.preview")
          return yield* Effect.die("Preview expected.");
        const unstartedOut = yield* executeSessionRequest(fx.services, {
          method: "session.switch.confirm",
          parameters: {
            commandId: unstartedPreview.commandId,
            expectedRevision: unstartedPreview.expectedRevision,
            inputDigest: unstartedPreview.inputDigest,
            mode: "in-place",
            proof: unstartedPreview.proof,
            sessionId: unstartedPreview.sessionId,
            target: unstartedPreview.target,
            validUntil: unstartedPreview.validUntil,
          },
        });
        expect(unstartedOut).toMatchObject({
          method: "session.switch.confirm",
          session: { state: "stopped" },
        });

        // Stopped child Session whose parent is non-local fails closed in requireResumeSlot when switching to starting.
        fx.rawDb
          .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
          .run(sid);
        fx.rawDb
          .prepare(
            "UPDATE session_runtime_activations SET status = 'stopped' WHERE session_id = ?",
          )
          .run(sid);
        fx.rawDb
          .prepare(
            "INSERT INTO session_delegations(child_session_id, parent_session_id, bound_host_authority, created_at) VALUES (?, 'session_remote_parent', 0, ?)",
          )
          .run(sid, sessionTestRecordedAt);
        expect(
          (yield* Effect.flip(
            executeSessionRequest(fx.services, {
              method: "session.switch.preview",
              parameters: {
                commandId: "cmd_child_resume_slot",
                mode: "in-place",
                sessionId: sid,
                target: { executor: EXECUTOR_IDS.pi },
              },
            }),
          )).code,
        ).toBe("storage_conflict");
      }),
  );
});
