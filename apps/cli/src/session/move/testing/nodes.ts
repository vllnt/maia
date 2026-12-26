import type { SessionCreationPlan } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import type { CliDependencies } from "../../../index.js";

import {
  type ArchiveInput,
  type Fleet,
  goLive,
  retire,
  sessionIdFor,
  sourceNow,
} from "./fleet.js";
import {
  at,
  projectId,
  record,
  refuse,
  refusedOutcome,
  reply,
  sourceId,
  STARTED_REVISION,
  turnId,
  workspaceId,
  worktree,
} from "./records.js";

const failArchive = (fleet: Fleet, name: string, input: ArchiveInput) => {
  fleet.archiveFailures -= 1;
  if (fleet.committed) retire(fleet, name, input);
  return fleet.archive === "unknown"
    ? refuse("outcome_unknown", input.commandId)
    : refuse("node_unavailable");
};

const archiveReply = (fleet: Fleet) => ({
  ...(fleet.coding
    ? {
        archive: {
          branch: worktree("archived").branch,
          branchRevision: "c".repeat(40),
          pruneAfter: at,
          snapshot: fleet.dirty ? "committed" : "clean",
        },
      }
    : {}),
  delivery: "new",
  method: "session.archive",
  session: { ...fleet.session, revision: "8", state: "stopped" },
});

const archiveSession =
  (fleet: Fleet, name: string): CliDependencies["archiveSession"] =>
  (input) => {
    fleet.calls.push(
      `${name} session.archive ${input.sessionId} ${input.commandId ?? "-"} ${input.expectedRevision} ${input.summary ?? "-"}`,
    );
    if (fleet.killAt === "before-archive") {
      fleet.killAt = undefined;
      return Effect.interrupt;
    }
    if (fleet.archiveFailures > 0) return failArchive(fleet, name, input);
    retire(fleet, name, input);
    if (fleet.killAt === "after-archive") {
      fleet.killAt = undefined;
      return Effect.interrupt;
    }
    return reply(archiveReply(fleet));
  };

const createSession =
  (fleet: Fleet, name: string): CliDependencies["createSession"] =>
  (input) => {
    fleet.calls.push(`${name} session.create ${input.commandId ?? "-"}`);
    fleet.creates.push(input);
    return reply({
      delivery: "new",
      method: "session.create",
      session: {
        ...fleet.session,
        id: sessionIdFor(fleet, input.commandId ?? ""),
        revision: "1",
        state: "created",
      },
    });
  };

const getReceipt =
  (fleet: Fleet, name: string): CliDependencies["getReceipt"] =>
  (commandId) => {
    fleet.calls.push(`${name} receipt.get ${commandId}`);
    return fleet.archived.has(commandId)
      ? reply({
          method: "receipt.get",
          receipt: {
            method: "session.archive",
            state: "succeeded",
            target: { id: sourceId, type: "session" },
          },
        })
      : refuse("resource_not_found");
  };

const planSessions =
  (fleet: Fleet, name: string): CliDependencies["planSessions"] =>
  (input) => {
    fleet.calls.push(`${name} plan`);
    fleet.planned.push(input);
    const commands = (suffix: string) =>
      `plan_${String(fleet.planned.length)}.${suffix}`;
    return reply<SessionCreationPlan>({
      items: [
        {
          commands: {
            create: commands("create"),
            send: commands("send"),
            start: commands("start"),
          },
          index: 0,
          line: 1,
          task: input.text,
        },
      ],
      refusals: [],
      session: input.session,
      workspaceId: input.workspaceId ?? workspaceId,
    });
  };

const recordProjectContext =
  (fleet: Fleet, name: string): CliDependencies["recordProjectContext"] =>
  (input) => {
    const key = input.commandId ?? "";
    fleet.calls.push(`${name} note.record ${key}`);
    fleet.recorded.push({ projectId: input.projectId });
    const note = fleet.notes.get(key) ?? {
      body: input.body,
      id: `note_${"0".repeat(31)}${String(fleet.notes.size + 1)}`,
    };
    fleet.notes.set(key, note);
    return reply({ delivery: "new", method: "project.context.record", note });
  };

const runSessions =
  (fleet: Fleet, name: string): CliDependencies["runSessions"] =>
  (plan, options) => {
    const key = plan.items[0]?.commands.create ?? "";
    const sessionId = sessionIdFor(fleet, key);
    if (options?.until === "created") {
      fleet.calls.push(`${name} session.create ${key}`);
      if (fleet.createFails) return reply([refusedOutcome(sessionId)]);
      return reply([
        { index: 0, receipts: {}, sent: {}, sessionId, stage: "created" },
      ]);
    }
    fleet.calls.push(`${name} run ${key}`);
    if (fleet.startFailures > 0) {
      fleet.startFailures -= 1;
      return reply([refusedOutcome(sessionId)]);
    }
    goLive(fleet, name, sessionId);
    return reply([
      { index: 0, receipts: {}, sent: {}, sessionId, stage: "sent", turnId },
    ]);
  };

const sendTurn =
  (fleet: Fleet, name: string): CliDependencies["sendTurn"] =>
  (input) => {
    fleet.calls.push(
      `${name} turn.send ${input.sessionId} ${input.expectedRevision}`,
    );
    fleet.prompts.push(input.prompt);
    return reply({
      delivery: "new",
      method: "turn.send",
      receipt: {},
      turn: {
        id: turnId,
        revision: "1",
        sessionId: input.sessionId,
        state: "queued",
      },
    });
  };

const showProjectContext =
  (fleet: Fleet, name: string): CliDependencies["showProjectContext"] =>
  (id) => {
    fleet.calls.push(`${name} note.show ${id}`);
    const note = [...fleet.notes.values()].find((found) => found.id === id);
    return note === undefined
      ? refuse("resource_not_found")
      : reply({ method: "project.context.show", note });
  };

const showSession =
  (fleet: Fleet, name: string): CliDependencies["showSession"] =>
  (id) => {
    fleet.calls.push(`${name} session.show`);
    if (name === fleet.holder && fleet.unreachable)
      return refuse("node_unavailable");
    if (name === fleet.holder && id === sourceId)
      return reply({ method: "session.show", session: sourceNow(fleet) });
    return fleet.live.has(`${name} ${id}`)
      ? reply({
          method: "session.show",
          session: { ...fleet.session, id, revision: STARTED_REVISION },
        })
      : refuse("resource_not_found");
  };

const showTurn =
  (fleet: Fleet, name: string): CliDependencies["showTurn"] =>
  () => {
    fleet.calls.push(`${name} turn.show`);
    return reply({
      method: "turn.show",
      turn: {
        createdAt: at,
        id: turnId,
        input: { text: "Fix the build", type: "text" },
        responseText: fleet.turnText,
        revision: "1",
        schemaVersion: 1,
        sessionId: sourceId,
        sessionRevision: "2",
        state: "completed",
        updatedAt: at,
      },
    });
  };

const showWorkspace =
  (fleet: Fleet, name: string): CliDependencies["showWorkspace"] =>
  (id) => {
    fleet.calls.push(`${name} workspace.show ${id}`);
    return reply({ method: "workspace.show", workspace: { id, projectId } });
  };

const startSession =
  (fleet: Fleet, name: string): CliDependencies["startSession"] =>
  (input) => {
    fleet.calls.push(
      `${name} session.start ${input.sessionId} ${input.expectedRevision}`,
    );
    goLive(fleet, name, input.sessionId);
    return reply({
      delivery: "new",
      method: "session.start",
      receipt: {},
      session: { ...fleet.session, id: input.sessionId, revision: "2" },
    });
  };

export const node = (fleet: Fleet, name: string): Partial<CliDependencies> => ({
  archiveSession: archiveSession(fleet, name),
  awaitSessionRunning: ({ sessionId }) =>
    reply({
      ...fleet.session,
      id: sessionId,
      revision: "3",
      state: "running",
    }),
  createSession: createSession(fleet, name),
  getReceipt: getReceipt(fleet, name),
  listRemoteNodes: () =>
    reply({ method: "node.remote.list", nodes: [record("worker")] }),
  planSessions: planSessions(fleet, name),
  recordProjectContext: recordProjectContext(fleet, name),
  runSessions: runSessions(fleet, name),
  sendTurn: sendTurn(fleet, name),
  showProjectContext: showProjectContext(fleet, name),
  showSession: showSession(fleet, name),
  showTurn: showTurn(fleet, name),
  showWorkspace: showWorkspace(fleet, name),
  startSession: startSession(fleet, name),
  waitTurns: () =>
    reply({ satisfied: true, turns: [{ id: turnId, state: "completed" }] }),
});
