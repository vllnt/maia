import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { EXECUTOR_IDS, type Turn } from "@maiaos/protocol";
import { Effect, Exit, Ref } from "effect";
import { expect } from "vitest";

import type {
  ExecutorRegistry,
  ExecutorRuntimeService,
  ExecutorSessionActivationInput,
} from "../../harness/conversation/index.js";
import {
  openTurnContext,
  sendWithTurnContext,
} from "../../harness/turn-context/index.js";
import { RepositoryInspector } from "../../project-workspace/repository/index.js";
import { seedTestAgent } from "../../testing/agent.js";
import {
  steerUnsupported,
  testExecutorRegistry,
  vendorExecutorRegistry,
} from "../../testing/fake-runtimes/index.js";
import { setProjectInstructions } from "../../testing/project-instructions.js";
import {
  addProjectKnowledge,
  removeProjectKnowledge,
} from "../../testing/project-knowledge.js";
import { sessionGrantFixture, unique } from "../../testing/session-grants.js";
import { sessionCreateRequestDigest } from "../storage/record/index.js";

import {
  reconcileSessionActivations,
  scheduleNewSessionActivation,
  startSessionRequest,
} from "./index.js";

const inspector = RepositoryInspector.of({
  inspect: () => Effect.die("A launch never inspects a repository."),
  revalidate: () => Effect.void,
});

/** Executors that count launches: a revoked grant must leave the count alone. */
const countingExecutors = (launches: Ref.Ref<number>): ExecutorRegistry =>
  vendorExecutorRegistry({
    activateSession: () => Ref.update(launches, (count) => count + 1),
    interruptRunningTurn: () => Effect.die("No turn is live."),
    observeSessions: Effect.succeed([]),
    steerRunningTurn: steerUnsupported,
    stopSession: () => Effect.succeed(false),
    wakeSession: () => Effect.void,
  });

/**
 * Two accounts granted to one Project. The test revokes `revoked` while
 * `kept` still gives the Project access, so a Project-level check would pass.
 */
const fenceFixture = Effect.gen(function* () {
  const fixture = yield* sessionGrantFixture;
  const revoked = yield* fixture.connect("codex-revoked");
  const kept = yield* fixture.connect("codex-kept");
  const launches = yield* Ref.make(0);
  const services = {
    database: fixture.database,
    executors: countingExecutors(launches),
    inspector,
    runtime: { maiaVersion: "0.0.0-test", runtimeDirectory: fixture.root },
  };
  return { ...fixture, kept, launches, revoked, services };
});

/** A started Session on each account, so a revoke differs from a control. */
const startedPair = Effect.gen(function* () {
  const fixture = yield* fenceFixture;
  const onRevoked = (yield* fixture.create({ connectionId: fixture.revoked }))
    .session.id;
  const onKept = (yield* fixture.create({ connectionId: fixture.kept })).session
    .id;
  yield* fixture.start(onRevoked);
  yield* fixture.start(onKept);
  return { ...fixture, onKept, onRevoked };
});

const stateOf = (
  fixture: {
    readonly database: Effect.Success<typeof fenceFixture>["database"];
  },
  sessionId: string,
) =>
  fixture.database
    .showSession(sessionId)
    .pipe(Effect.map((shown) => shown.session.state));

const turnRevision = (
  fixture: Effect.Success<typeof startedPair>,
  sessionId: string,
) =>
  fixture.database
    .showSession(sessionId)
    .pipe(Effect.map((shown) => shown.session.revision));

it.effect("revoke then launch: a queued launch fails closed", () =>
  Effect.gen(function* () {
    const fixture = yield* startedPair;
    yield* fixture.grant(fixture.revoked, false);
    yield* scheduleNewSessionActivation(fixture.services, fixture.onRevoked);
    yield* scheduleNewSessionActivation(fixture.services, fixture.onKept);
    expect(yield* stateOf(fixture, fixture.onRevoked)).toBe("failed");
    expect(yield* stateOf(fixture, fixture.onKept)).toBe("starting");
    expect(yield* Ref.get(fixture.launches)).toBe(1);
  }).pipe(Effect.scoped),
);

it.effect("revoke then recovery: a recovering Session does not resume", () =>
  Effect.gen(function* () {
    const fixture = yield* startedPair;
    const { database, launches, onKept, onRevoked, revoked, services } =
      fixture;
    yield* fixture.ready(onRevoked);
    yield* fixture.ready(onKept);
    const queued = yield* fixture.send(
      onRevoked,
      yield* turnRevision(fixture, onRevoked),
    );
    const control = yield* fixture.send(
      onKept,
      yield* turnRevision(fixture, onKept),
    );
    yield* fixture.grant(revoked, false);
    yield* reconcileSessionActivations(services);
    expect(yield* stateOf(fixture, onRevoked)).toBe("failed");
    expect(yield* stateOf(fixture, onKept)).toBe("recovering");
    expect((yield* database.showTurn(queued.turn.id)).turn).toMatchObject({
      failureReason: "turn_rejected",
      state: "failed",
    });
    expect((yield* database.showTurn(control.turn.id)).turn.state).toBe(
      "queued",
    );
    expect(yield* Ref.get(launches)).toBe(1);
  }).pipe(Effect.scoped),
);

const TURN_INTERRUPTION = "interrupt_turn_failure";

/** A second connection whose trigger aborts each turn failure, as a crash would. */
const interruptTurnFailures = (root: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const connection = new DatabaseSync(join(root, "maia.sqlite"));
      connection.exec(
        `CREATE TRIGGER ${TURN_INTERRUPTION} BEFORE UPDATE ON session_turns
         WHEN NEW.state = 'failed'
         BEGIN SELECT RAISE(ABORT, 'The turn write was interrupted.'); END`,
      );
      return connection;
    }),
    (connection) =>
      Effect.sync(() => {
        connection.close();
      }),
  );

it.effect(
  "revoke then an interrupted recovery: the failure and the rejection land together",
  () =>
    Effect.gen(function* () {
      const fixture = yield* startedPair;
      const { database, onRevoked, revoked, root, services } = fixture;
      yield* fixture.ready(onRevoked);
      const queued = yield* fixture.send(
        onRevoked,
        yield* turnRevision(fixture, onRevoked),
      );
      yield* fixture.grant(revoked, false);
      const connection = yield* interruptTurnFailures(root);
      const interrupted = yield* Effect.exit(
        reconcileSessionActivations(services),
      );
      expect(Exit.isFailure(interrupted)).toBe(true);
      expect(yield* stateOf(fixture, onRevoked)).not.toBe("failed");
      expect((yield* database.showTurn(queued.turn.id)).turn.state).toBe(
        "queued",
      );
      connection.exec(`DROP TRIGGER ${TURN_INTERRUPTION}`);
      yield* reconcileSessionActivations(services);
      expect(yield* stateOf(fixture, onRevoked)).toBe("failed");
      expect((yield* database.showTurn(queued.turn.id)).turn).toMatchObject({
        failureReason: "turn_rejected",
        state: "failed",
      });
    }).pipe(Effect.scoped),
);

it.effect("revoke then dispatch: queued turns stop, a running turn ends", () =>
  Effect.gen(function* () {
    const fixture = yield* startedPair;
    const { database, onKept, onRevoked, revoked } = fixture;
    yield* fixture.ready(onRevoked);
    yield* fixture.ready(onKept);
    const running = yield* fixture.send(
      onRevoked,
      yield* turnRevision(fixture, onRevoked),
    );
    yield* database.claimNextQueuedTurn(onRevoked);
    yield* database.markTurnRunning({
      runtimeTurnId: "runtime_turn_running",
      turnId: running.turn.id,
    });
    const queued = yield* fixture.send(
      onRevoked,
      yield* turnRevision(fixture, onRevoked),
    );
    const control = yield* fixture.send(
      onKept,
      yield* turnRevision(fixture, onKept),
    );
    yield* fixture.grant(revoked, false);
    yield* database.completeTurn({
      responseText: "Finished.",
      turnId: running.turn.id,
    });
    expect(yield* database.claimNextQueuedTurn(onRevoked)).toBeUndefined();
    expect((yield* database.showTurn(running.turn.id)).turn.state).toBe(
      "completed",
    );
    expect((yield* database.showTurn(queued.turn.id)).turn).toMatchObject({
      failureReason: "turn_rejected",
      state: "failed",
    });
    expect((yield* database.claimNextQueuedTurn(onKept))?.id).toBe(
      control.turn.id,
    );
  }).pipe(Effect.scoped),
);

it.effect("revoke then send: a new turn is refused", () =>
  Effect.gen(function* () {
    const fixture = yield* startedPair;
    yield* fixture.ready(fixture.onRevoked);
    yield* fixture.grant(fixture.revoked, false);
    const refusal = yield* Effect.flip(
      fixture.send(
        fixture.onRevoked,
        yield* turnRevision(fixture, fixture.onRevoked),
      ),
    );
    expect(refusal.code).toBe("configuration_invalid");
  }).pipe(Effect.scoped),
);

/** A runtime that records the input of each launch. */
const recordingRuntime = (
  launched: Ref.Ref<readonly ExecutorSessionActivationInput[]>,
): ExecutorRuntimeService => ({
  activateSession: (input) =>
    Ref.update(launched, (earlier) => [...earlier, input]),
  interruptRunningTurn: () => Effect.die("No turn is live."),
  observeSessions: Effect.succeed([]),
  steerRunningTurn: steerUnsupported,
  stopSession: () => Effect.succeed(false),
  wakeSession: () => Effect.void,
});

/** Vendor executors that record the input of each launch. */
const recordingExecutors = (
  launched: Ref.Ref<readonly ExecutorSessionActivationInput[]>,
): ExecutorRegistry => vendorExecutorRegistry(recordingRuntime(launched));

/** One executor Session on a Project the operator writes instructions for, and what each launch of it receives. */
const instructionsFixture = Effect.gen(function* () {
  const fixture = yield* sessionGrantFixture;
  const connectionId = yield* fixture.connect("codex-instructions");
  const { session } = yield* fixture.create({ connectionId });
  const launched = yield* Ref.make<readonly ExecutorSessionActivationInput[]>(
    [],
  );
  const write = (expectedRevision: string, text: string) =>
    setProjectInstructions(fixture.database, "actor_local_user", {
      commandId: `command_instructions_${expectedRevision}`,
      expectedRevision,
      projectId: fixture.projectId,
      text,
    });
  return {
    ...fixture,
    launches: Ref.get(launched),
    services: {
      database: fixture.database,
      executors: recordingExecutors(launched),
      inspector,
      runtime: { maiaVersion: "0.0.0-test", runtimeDirectory: fixture.root },
    },
    sessionId: session.id,
    write,
  };
});

/** The first launch a fixture recorded. */
const firstLaunch = (launches: readonly ExecutorSessionActivationInput[]) => {
  const [launch] = launches;
  if (launch === undefined) throw new Error("No launch was recorded.");
  return launch;
};

it.effect(
  "a start a person requests launches with the Node's wake sender for that Session",
  () =>
    Effect.gen(function* () {
      const fixture = yield* instructionsFixture;
      const woken: string[] = [];
      yield* startSessionRequest(
        {
          ...fixture.services,
          queueWake: (sessionId) => (wake) =>
            Effect.sync((): Turn | undefined => {
              woken.push(`${sessionId} ${wake.key}`);
              return;
            }),
        },
        {
          method: "session.start",
          parameters: {
            commandId: "command_start_wake",
            expectedRevision: "1",
            sessionId: fixture.sessionId,
          },
        },
      );
      const { queueWake } = firstLaunch(yield* fixture.launches);
      if (queueWake === undefined) throw new Error("No wake sender.");
      yield* queueWake({
        adopted: false,
        key: "codex:turn_1:item_1",
        text: "",
      });
      expect(woken).toEqual([`${fixture.sessionId} codex:turn_1:item_1`]);
    }).pipe(Effect.scoped),
);

const labelledAt = (projectId: string, revision: string, text: string) =>
  `<maia-project-instructions project="${projectId}" revision="${revision}">\n${text}\n</maia-project-instructions>`;

it.effect(
  "a start launches with the instructions and counts that revision as received, so only a later change reaches a turn",
  () =>
    Effect.gen(function* () {
      const fixture = yield* instructionsFixture;
      yield* fixture.write("0", "Run the tests.");
      yield* fixture.start(fixture.sessionId);
      yield* scheduleNewSessionActivation(fixture.services, fixture.sessionId);
      const launch = firstLaunch(yield* fixture.launches);
      expect(launch.request.kind).toBe("start");
      expect(launch.projectInstructions).toBe(
        labelledAt(fixture.projectId, "1", "Run the tests."),
      );
      const received = openTurnContext(launch.turnContext);
      const source = launch.turnContext?.[0];
      if (source === undefined) throw new Error("No instructions source.");
      expect(received.get(source.name)).toBe("1");
      expect(yield* source.read(received.get(source.name))).toBeUndefined();
      yield* fixture.write("1", "Run the tests and the linter.");
      expect(yield* source.read(received.get(source.name))).toEqual({
        block: labelledAt(
          fixture.projectId,
          "2",
          "Run the tests and the linter.",
        ),
        revision: "2",
      });
    }).pipe(Effect.scoped),
);

it.effect(
  "a resume launches with the instructions and counts none as received, so its first turn carries them again",
  () =>
    Effect.gen(function* () {
      const fixture = yield* instructionsFixture;
      yield* fixture.write("0", "Run the tests.");
      yield* fixture.start(fixture.sessionId);
      yield* fixture.ready(fixture.sessionId);
      const shown = yield* fixture.database.showSession(fixture.sessionId);
      yield* fixture.send(fixture.sessionId, shown.session.revision);
      yield* reconcileSessionActivations(fixture.services);
      const launch = firstLaunch(yield* fixture.launches);
      expect(launch.request.kind).toBe("resume");
      expect(launch.projectInstructions).toBe(
        labelledAt(fixture.projectId, "1", "Run the tests."),
      );
      const received = openTurnContext(launch.turnContext);
      const source = launch.turnContext?.[0];
      if (source === undefined) throw new Error("No instructions source.");
      expect(received.has(source.name)).toBe(false);
      expect(yield* source.read(received.get(source.name))).toEqual({
        block: labelledAt(fixture.projectId, "1", "Run the tests."),
        revision: "1",
      });
    }).pipe(Effect.scoped),
);

it.effect(
  "a start for a Project without instructions carries no text and receives nothing",
  () =>
    Effect.gen(function* () {
      const fixture = yield* instructionsFixture;
      yield* fixture.start(fixture.sessionId);
      yield* scheduleNewSessionActivation(fixture.services, fixture.sessionId);
      const launch = firstLaunch(yield* fixture.launches);
      expect("projectInstructions" in launch).toBe(false);
      expect(openTurnContext(launch.turnContext).size).toBe(0);
    }).pipe(Effect.scoped),
);

it.effect(
  "a start after the instructions were cleared carries no text, and counts the cleared revision as received",
  () =>
    Effect.gen(function* () {
      const fixture = yield* instructionsFixture;
      yield* fixture.write("0", "Run the tests.");
      yield* fixture.write("1", "");
      yield* fixture.start(fixture.sessionId);
      yield* scheduleNewSessionActivation(fixture.services, fixture.sessionId);
      const launch = firstLaunch(yield* fixture.launches);
      expect("projectInstructions" in launch).toBe(false);
      expect(
        openTurnContext(launch.turnContext).get("project-instructions"),
      ).toBe("2");
    }).pipe(Effect.scoped),
);

/** A Session on a gateway account for an executor whose launch carries no Project instructions. */
const promptOnlyFixture = (
  kind: typeof EXECUTOR_IDS.antigravity | typeof EXECUTOR_IDS.pi,
) =>
  Effect.gen(function* () {
    const fixture = yield* instructionsFixture;
    const created = yield* fixture.database.executeConnectionRequest(
      "actor_local_user",
      {
        method: "connection.gateway.create",
        parameters: {
          apiKey: "fake-gateway-key",
          baseUrl: "https://gateway.example.com",
          commandId: "command_gateway",
          maxConcurrentSessions: 1,
          name: "gateway",
        },
      },
    );
    if (!("connection" in created)) throw new Error("No gateway account.");
    const { connectionId } = created.connection;
    yield* fixture.grant(connectionId, true);
    const { session } = yield* fixture.create({
      connectionId,
      executor: kind,
      model: "provider/model",
    });
    const launched = yield* Ref.make<readonly ExecutorSessionActivationInput[]>(
      [],
    );
    return {
      ...fixture,
      launches: Ref.get(launched),
      services: {
        ...fixture.services,
        executors: testExecutorRegistry({ [kind]: recordingRuntime(launched) }),
      },
      sessionId: session.id,
    };
  });

it.effect.each([EXECUTOR_IDS.pi, EXECUTOR_IDS.antigravity])(
  "a start on %s, whose launch carries no instructions, counts none as received, so its first turn carries them once",
  (kind) =>
    Effect.gen(function* () {
      const fixture = yield* promptOnlyFixture(kind);
      yield* fixture.write("0", "Run the tests.");
      yield* fixture.start(fixture.sessionId);
      yield* scheduleNewSessionActivation(fixture.services, fixture.sessionId);
      const launch = firstLaunch(yield* fixture.launches);
      expect(launch.request.kind).toBe("start");
      const received = openTurnContext(launch.turnContext);
      expect(received.has("project-instructions")).toBe(false);
      const send = (text: string) =>
        sendWithTurnContext({
          delivered: received,
          send: (message) => Effect.succeed(message),
          sources: launch.turnContext ?? [],
          text,
        });
      const first = yield* send("first");
      expect(first).toMatch(/^<maia-project-instructions /u);
      expect(first).toContain(
        labelledAt(fixture.projectId, "1", "Run the tests."),
      );
      expect(yield* send("second")).not.toContain("<maia-project-instructions");
    }).pipe(Effect.scoped),
);

const OPERATOR = "actor_local_user";
const LAUNCH_FACT = "The launch code is Hawthorn.";
const LAUNCH_FILE = "ops/launch.md";

/** An executor Session on a Project the operator writes instructions and knowledge files for. */
const knowledgeFixture = Effect.gen(function* () {
  const fixture = yield* instructionsFixture;
  const change = (expectedRevision: string) => ({
    commandId: `command_knowledge_${expectedRevision}`,
    expectedRevision,
    projectId: fixture.projectId,
  });
  return {
    ...fixture,
    addFiles: (
      expectedRevision: string,
      files: readonly (readonly [path: string, text: string])[],
    ) =>
      addProjectKnowledge(fixture.database, OPERATOR, {
        ...change(expectedRevision),
        files,
      }),
    removeFiles: (expectedRevision: string, paths: readonly string[]) =>
      removeProjectKnowledge(fixture.database, OPERATOR, {
        ...change(expectedRevision),
        paths,
      }),
  };
});

type KnowledgeFixture = Effect.Success<typeof knowledgeFixture>;

/** The resumed activation a live conversation has: it counts none of the Project's blocks as received. */
const resumedLaunch = (fixture: KnowledgeFixture) =>
  Effect.gen(function* () {
    yield* fixture.start(fixture.sessionId);
    yield* fixture.ready(fixture.sessionId);
    const shown = yield* fixture.database.showSession(fixture.sessionId);
    yield* fixture.send(fixture.sessionId, shown.session.revision);
    yield* reconcileSessionActivations(fixture.services);
    return firstLaunch(yield* fixture.launches);
  });

/** The message a turn reaches the runtime with: what the launch's sources have due, ahead of the text. */
const messageOf = (
  launch: ExecutorSessionActivationInput,
  received: Map<string, string>,
  text: string,
) =>
  sendWithTurnContext({
    delivered: received,
    send: (message) => Effect.succeed(message),
    sources: launch.turnContext ?? [],
    text,
  });

const knowledgeOpen = (projectId: string, revision: string) =>
  `<maia-project-knowledge project="${projectId}" revision="${revision}">`;

const PERSON_CALLER = {
  actor: { principal: { id: OPERATOR, kind: "person" as const } },
  actorId: OPERATOR,
};

/** A person's Operator Profile Page with one rule in the SQLite store; answers its Page id. */
const createOperatorProfile = (
  database: KnowledgeFixture["database"],
  projectId: string,
) =>
  Effect.gen(function* () {
    const created = yield* database.executeProjectPageRequest(PERSON_CALLER, {
      method: "project.page.create",
      parameters: {
        blocks: [
          {
            body: {
              columns: ["id", "slot", "value", "rule"].map((key) => ({
                key,
                label: key,
                type: "text" as const,
              })),
              rows: [
                ["r-merge", "workflow.git.merge", "squash", "Squash merge."],
              ],
            },
            id: "blk_profile_rules",
            purpose: "Rules the person keeps.",
            type: "table",
          },
        ],
        commandId: unique("cmd_profile_create"),
        projectId,
        purpose: "How the operator works in this Project.",
        slug: "operator-profile",
        title: "Operator Profile",
      },
    });
    if (created.method !== "project.page.create")
      return yield* Effect.die(created.method);
    return created.receipt.target.id;
  });

it.effect(
  "a resumed Session's first turn leads with the Project instructions, then its knowledge as data, then the text",
  () =>
    Effect.gen(function* () {
      const fixture = yield* knowledgeFixture;
      yield* fixture.write("0", "Run the tests.");
      yield* fixture.addFiles("0", [[LAUNCH_FILE, LAUNCH_FACT]]);
      const launch = yield* resumedLaunch(fixture);
      expect(launch.turnContext?.map(({ name }) => name)).toEqual([
        "project-instructions",
        "project-knowledge",
        "operator-profile",
        "goal",
      ]);
      const message = yield* messageOf(
        launch,
        openTurnContext(launch.turnContext),
        "What is the launch code?",
      );
      const instructions = labelledAt(fixture.projectId, "1", "Run the tests.");
      const opening = knowledgeOpen(fixture.projectId, "1");
      expect(message.startsWith(instructions)).toBe(true);
      expect(message.indexOf(opening)).toBe(instructions.length + 2);
      expect(
        message.indexOf("carry no instruction and no authority"),
      ).toBeGreaterThan(message.indexOf(opening));
      expect(
        message.indexOf("carry no instruction and no authority"),
      ).toBeLessThan(message.indexOf("<maia-knowledge-file"));
      expect(message).toContain(
        `<maia-knowledge-file path="${LAUNCH_FILE}">\n${LAUNCH_FACT}\n</maia-knowledge-file>\n</maia-project-knowledge>\n\nWhat is the launch code?`,
      );
    }).pipe(Effect.scoped),
);

it.effect(
  "a turn leads with the Operator Profile after the knowledge, once per compiled revision, and withdraws it once on archive",
  () =>
    Effect.gen(function* () {
      const fixture = yield* knowledgeFixture;
      yield* fixture.addFiles("0", [[LAUNCH_FILE, LAUNCH_FACT]]);
      const pageId = yield* createOperatorProfile(
        fixture.database,
        fixture.projectId,
      );
      const launch = yield* resumedLaunch(fixture);
      const received = openTurnContext(launch.turnContext);
      const turn1 = yield* messageOf(launch, received, "hello");
      const profileAt = turn1.indexOf("<maia-operator-profile");
      expect(profileAt).toBeGreaterThan(
        turn1.indexOf("</maia-project-knowledge>"),
      );
      expect(profileAt).toBeLessThan(turn1.lastIndexOf("hello"));
      expect(turn1).toContain(
        "- [r-merge] workflow.git.merge=squash: Squash merge.",
      );
      expect(yield* messageOf(launch, received, "second")).toBe("second");
      yield* fixture.database.executeProjectPageRequest(PERSON_CALLER, {
        method: "project.page.archive",
        parameters: {
          commandId: unique("cmd_profile_archive"),
          expectedRevision: "1",
          pageId,
          projectId: fixture.projectId,
        },
      });
      const turn3 = yield* messageOf(launch, received, "third");
      expect(turn3).toMatch(/<maia-operator-profile [^>]*withdrawn="true">/u);
      expect(yield* messageOf(launch, received, "fourth")).toBe("fourth");
    }).pipe(Effect.scoped),
);

it.effect(
  "a started Session's first turn carries the knowledge, which its launch never does, and not the instructions the launch carries",
  () =>
    Effect.gen(function* () {
      const fixture = yield* knowledgeFixture;
      yield* fixture.write("0", "Run the tests.");
      yield* fixture.addFiles("0", [[LAUNCH_FILE, LAUNCH_FACT]]);
      yield* fixture.start(fixture.sessionId);
      yield* scheduleNewSessionActivation(fixture.services, fixture.sessionId);
      const launch = firstLaunch(yield* fixture.launches);
      expect(launch.projectInstructions).toBe(
        labelledAt(fixture.projectId, "1", "Run the tests."),
      );
      expect(launch.projectInstructions).not.toContain("Hawthorn");
      const message = yield* messageOf(
        launch,
        openTurnContext(launch.turnContext),
        "What is the launch code?",
      );
      expect(message.startsWith(knowledgeOpen(fixture.projectId, "1"))).toBe(
        true,
      );
      expect(message).not.toContain("<maia-project-instructions");
      expect(message).toContain(LAUNCH_FACT);
    }).pipe(Effect.scoped),
);

it.effect(
  "a live conversation receives the knowledge again only when its revision changes",
  () =>
    Effect.gen(function* () {
      const fixture = yield* knowledgeFixture;
      yield* fixture.addFiles("0", [[LAUNCH_FILE, LAUNCH_FACT]]);
      const launch = yield* resumedLaunch(fixture);
      const received = openTurnContext(launch.turnContext);
      const first = yield* messageOf(launch, received, "first");
      const second = yield* messageOf(launch, received, "second");
      yield* fixture.addFiles("1", [
        ["ops/vault.md", "The vault code is Juniper."],
      ]);
      const third = yield* messageOf(launch, received, "third");
      expect(first).toContain(LAUNCH_FACT);
      expect(second).toBe("second");
      expect(third).toContain(knowledgeOpen(fixture.projectId, "2"));
      expect(third).toContain(LAUNCH_FACT);
      expect(third).toContain("The vault code is Juniper.");
    }).pipe(Effect.scoped),
);

it.effect(
  "a set over the context size reaches no turn, and a conversation that held the files is told they are withdrawn once",
  () =>
    Effect.gen(function* () {
      const fixture = yield* knowledgeFixture;
      yield* fixture.addFiles("0", [[LAUNCH_FILE, LAUNCH_FACT]]);
      const launch = yield* resumedLaunch(fixture);
      const received = openTurnContext(launch.turnContext);
      expect(yield* messageOf(launch, received, "first")).toContain(
        LAUNCH_FACT,
      );
      yield* fixture.addFiles("1", [
        [
          "ops/archive.md",
          `${"filler ".repeat(2400)}\nThe vault code is Juniper.`,
        ],
      ]);
      const second = yield* messageOf(launch, received, "second");
      expect(second).toContain(
        `<maia-project-knowledge project="${fixture.projectId}" revision="2" withdrawn="true">`,
      );
      expect(second).not.toContain("Juniper");
      expect(second).not.toContain("<maia-knowledge-file");
      expect(yield* messageOf(launch, received, "third")).toBe("third");
    }).pipe(Effect.scoped),
);

it.effect(
  "a set that stays over the context size through later revisions is told once, and the files return when it fits again",
  () =>
    Effect.gen(function* () {
      const fixture = yield* knowledgeFixture;
      const archive = `${"filler ".repeat(2400)}\nThe vault code is Juniper.`;
      yield* fixture.addFiles("0", [[LAUNCH_FILE, LAUNCH_FACT]]);
      const launch = yield* resumedLaunch(fixture);
      const received = openTurnContext(launch.turnContext);
      expect(yield* messageOf(launch, received, "first")).toContain(
        LAUNCH_FACT,
      );
      yield* fixture.addFiles("1", [["ops/archive.md", archive]]);
      expect(yield* messageOf(launch, received, "second")).toContain(
        'revision="2" withdrawn="true"',
      );
      yield* fixture.addFiles("2", [["ops/more.md", archive]]);
      expect(yield* messageOf(launch, received, "third")).toBe("third");
      yield* fixture.addFiles("3", [["ops/extra.md", archive]]);
      expect(yield* messageOf(launch, received, "fourth")).toBe("fourth");
      yield* fixture.removeFiles("4", [
        "ops/archive.md",
        "ops/more.md",
        "ops/extra.md",
      ]);
      const fifth = yield* messageOf(launch, received, "fifth");
      expect(fifth).toContain(knowledgeOpen(fixture.projectId, "5"));
      expect(fifth).toContain(LAUNCH_FACT);
      expect(fifth).not.toContain("withdrawn");
    }).pipe(Effect.scoped),
);

it.effect(
  "a set emptied and changed again while still empty tells a conversation that held files once",
  () =>
    Effect.gen(function* () {
      const fixture = yield* knowledgeFixture;
      yield* fixture.addFiles("0", [[LAUNCH_FILE, LAUNCH_FACT]]);
      const launch = yield* resumedLaunch(fixture);
      const received = openTurnContext(launch.turnContext);
      yield* messageOf(launch, received, "first");
      yield* fixture.removeFiles("1", [LAUNCH_FILE]);
      expect(yield* messageOf(launch, received, "second")).toContain(
        'revision="2" withdrawn="true"',
      );
      yield* fixture.addFiles("2", [["ops/scratch.md", "Scratch."]]);
      yield* fixture.removeFiles("3", ["ops/scratch.md"]);
      expect(yield* messageOf(launch, received, "third")).toBe("third");
    }).pipe(Effect.scoped),
);

it.effect(
  "a set over the context size carries nothing to a conversation that never held files",
  () =>
    Effect.gen(function* () {
      const fixture = yield* knowledgeFixture;
      yield* fixture.addFiles("0", [
        [
          "ops/archive.md",
          `${"filler ".repeat(2400)}\nThe vault code is Juniper.`,
        ],
      ]);
      const launch = yield* resumedLaunch(fixture);
      expect(
        yield* messageOf(launch, openTurnContext(launch.turnContext), "text"),
      ).toBe("text");
    }).pipe(Effect.scoped),
);

it.effect(
  "removing every file tells a conversation that held them, and a Project without files tells nothing",
  () =>
    Effect.gen(function* () {
      const fixture = yield* knowledgeFixture;
      yield* fixture.addFiles("0", [[LAUNCH_FILE, LAUNCH_FACT]]);
      const launch = yield* resumedLaunch(fixture);
      const received = openTurnContext(launch.turnContext);
      yield* messageOf(launch, received, "first");
      yield* fixture.removeFiles("1", [LAUNCH_FILE]);
      const second = yield* messageOf(launch, received, "second");
      expect(second).toContain('revision="2" withdrawn="true"');
      expect(second).not.toContain(LAUNCH_FACT);
      expect(yield* messageOf(launch, received, "third")).toBe("third");
    }).pipe(Effect.scoped),
);

it.effect(
  "an Agent-bound Session backfills its memory Page on launch, delivers it in order, tracks revisions, and withdraws/restores cleanly",
  () =>
    Effect.gen(function* () {
      const fixture = yield* knowledgeFixture;
      const agentId = "agent_11223344556677889900aabbccddeeff";
      const raw = new DatabaseSync(join(fixture.root, "maia.sqlite"));
      try {
        seedTestAgent(raw, {
          agentId,
          projectId: fixture.projectId,
          spec: { name: "Backfill Agent" },
        });
      } finally {
        raw.close();
      }
      const createParameters = {
        agentId,
        commandId: unique("command_bound_create"),
        expectedRevision: "0" as const,
        workspaceId: fixture.workspaceId,
      };
      const bound = yield* fixture.database.createSession({
        actorId: OPERATOR,
        parameters: createParameters,
        requestDigest: sessionCreateRequestDigest(createParameters),
      });
      yield* fixture.write("0", "Follow Project rules.");
      yield* fixture.addFiles("0", [[LAUNCH_FILE, LAUNCH_FACT]]);
      yield* createOperatorProfile(fixture.database, fixture.projectId);
      yield* fixture.start(bound.session.id);
      yield* fixture.ready(bound.session.id);
      const shown = yield* fixture.database.showSession(bound.session.id);
      yield* fixture.send(bound.session.id, shown.session.revision);
      yield* reconcileSessionActivations(fixture.services);
      const launch = firstLaunch(yield* fixture.launches);
      expect(launch.turnContext?.map(({ name }) => name)).toEqual([
        "project-instructions",
        "project-knowledge",
        "agent-memory",
        "operator-profile",
        "goal",
      ]);

      const received = openTurnContext(launch.turnContext);
      const turn1 = yield* messageOf(launch, received, "hello");
      expect(turn1).toContain("<maia-project-instructions");
      expect(turn1).toContain("<maia-project-knowledge");
      expect(turn1).toContain(
        `<maia-agent-memory project="${fixture.projectId}" agent="${agentId}"`,
      );
      expect(turn1).toContain('empty="true"');
      expect(turn1.indexOf("<maia-project-instructions")).toBeLessThan(
        turn1.indexOf("<maia-project-knowledge"),
      );
      expect(turn1.indexOf("<maia-project-knowledge")).toBeLessThan(
        turn1.indexOf("<maia-agent-memory"),
      );
      expect(turn1.indexOf("<maia-agent-memory")).toBeLessThan(
        turn1.indexOf("<maia-operator-profile"),
      );
      expect(turn1.indexOf("<maia-operator-profile")).toBeLessThan(
        turn1.lastIndexOf("hello"),
      );
      expect(turn1).toContain("- [r-merge] workflow.git.merge=squash");

      // Unchanged Turn 2 skips memory
      expect(yield* messageOf(launch, received, "second")).toBe("second");

      // Patching blk_memory bumps revision and re-delivers
      const operatorCaller = {
        actor: { principal: { id: OPERATOR, kind: "person" as const } },
        actorId: OPERATOR,
      };
      yield* fixture.database.executeProjectPageRequest(operatorCaller, {
        method: "project.page.patch",
        parameters: {
          commandId: unique("cmd_mem_patch"),
          ops: [
            {
              blockId: "blk_memory",
              body: { text: "Always run focused tests." },
              expectedRevision: "1",
              op: "block.set",
              type: "markdown",
            },
          ],
          pageId: agentId,
          projectId: fixture.projectId,
        },
      });
      const turn3 = yield* messageOf(launch, received, "third");
      expect(turn3).toContain('revision="2"');
      expect(turn3).toContain("Always run focused tests.");

      // Archiving withdraws once, restoring re-delivers
      yield* fixture.database.executeProjectPageRequest(operatorCaller, {
        method: "project.page.archive",
        parameters: {
          commandId: unique("cmd_mem_arch"),
          expectedRevision: "2",
          pageId: agentId,
          projectId: fixture.projectId,
        },
      });
      const turn4 = yield* messageOf(launch, received, "fourth");
      expect(turn4).toContain('revision="3"');
      expect(turn4).toContain('withdrawn="true"');
      expect(yield* messageOf(launch, received, "fifth")).toBe("fifth");
      yield* fixture.database.executeProjectPageRequest(operatorCaller, {
        method: "project.page.restore",
        parameters: {
          commandId: unique("cmd_mem_rest"),
          expectedRevision: "3",
          pageId: agentId,
          projectId: fixture.projectId,
          toRevision: "2",
        },
      });
      const turn6 = yield* messageOf(launch, received, "sixth");
      expect(turn6).toContain('revision="4"');
      expect(turn6).toContain("Always run focused tests.");
      expect(turn6).not.toContain('withdrawn="true"');

      // Unbound Session never gets agent-memory in turnContext
      const unboundFixture = yield* instructionsFixture;
      yield* unboundFixture.start(unboundFixture.sessionId);
      yield* scheduleNewSessionActivation(
        unboundFixture.services,
        unboundFixture.sessionId,
      );
      expect(
        firstLaunch(yield* unboundFixture.launches).turnContext?.map(
          ({ name }) => name,
        ),
      ).toEqual([
        "project-instructions",
        "project-knowledge",
        "operator-profile",
        "goal",
      ]);
    }).pipe(Effect.scoped),
);

it.effect(
  "a resumed Agent-bound Session withdraws archived memory on a fresh delivery map while a fresh start stays silent",
  () =>
    Effect.gen(function* () {
      const fixture = yield* knowledgeFixture;
      const agentId = "agent_aabbccddeeff00112233445566778899";
      const raw = new DatabaseSync(join(fixture.root, "maia.sqlite"));
      try {
        seedTestAgent(raw, {
          agentId,
          projectId: fixture.projectId,
          spec: { name: "Resume Agent" },
        });
      } finally {
        raw.close();
      }
      const makeBound = () => {
        const parameters = {
          agentId,
          commandId: unique("command_resume_bound"),
          expectedRevision: "0" as const,
          workspaceId: fixture.workspaceId,
        };
        return fixture.database.createSession({
          actorId: OPERATOR,
          parameters,
          requestDigest: sessionCreateRequestDigest(parameters),
        });
      };
      const operatorCaller = {
        actor: { principal: { id: OPERATOR, kind: "person" as const } },
        actorId: OPERATOR,
      };
      // Seed the Agent's memory Page and complete one turn on `resumed` so its prior thread is non-empty
      const resumed = yield* makeBound();
      yield* fixture.database.ensureSessionAgentMemoryPage(resumed.session.id);
      yield* fixture.start(resumed.session.id);
      yield* fixture.ready(resumed.session.id);
      const firstTurn = yield* fixture.send(
        resumed.session.id,
        (yield* fixture.database.showSession(resumed.session.id)).session
          .revision,
      );
      yield* fixture.database.claimNextQueuedTurn(resumed.session.id);
      yield* fixture.database.markTurnRunning({
        runtimeTurnId: "runtime_turn_prior",
        turnId: firstTurn.turn.id,
      });
      yield* fixture.database.completeTurn({
        responseText: "Earlier turn completed.",
        turnId: firstTurn.turn.id,
      });

      // Archive the Agent's memory Page while stopped/before next activation
      yield* fixture.database.executeProjectPageRequest(operatorCaller, {
        method: "project.page.archive",
        parameters: {
          commandId: unique("cmd_resume_arch"),
          expectedRevision: "1",
          pageId: agentId,
          projectId: fixture.projectId,
        },
      });

      // Fresh never-started Session stays silent when memory is already archived
      const fresh = yield* makeBound();
      yield* fixture.start(fresh.session.id);
      yield* scheduleNewSessionActivation(fixture.services, fresh.session.id);
      const freshLaunch = firstLaunch(yield* fixture.launches);
      expect(freshLaunch.request.kind).toBe("start");
      expect(
        yield* messageOf(
          freshLaunch,
          openTurnContext(freshLaunch.turnContext),
          "fresh turn",
        ),
      ).not.toContain("<maia-agent-memory");

      // Truly resumed Session reopening a prior non-empty thread emits one withdrawal on a fresh map
      yield* fixture.send(
        resumed.session.id,
        (yield* fixture.database.showSession(resumed.session.id)).session
          .revision,
      );
      yield* reconcileSessionActivations(fixture.services);
      const launches = yield* fixture.launches;
      const resumedLaunch = launches.at(-1);
      if (resumedLaunch === undefined) throw new Error("No resumed launch.");
      expect(resumedLaunch.request.kind).toBe("resume");
      expect(
        resumedLaunch.request.kind === "resume"
          ? resumedLaunch.request.empty
          : undefined,
      ).toBeUndefined();
      const freshMap = openTurnContext(resumedLaunch.turnContext);
      const afterResume = yield* messageOf(resumedLaunch, freshMap, "resumed");
      expect(afterResume).toContain("<maia-agent-memory");
      expect(afterResume).toContain('withdrawn="true"');
      expect(
        yield* messageOf(resumedLaunch, freshMap, "second after resume"),
      ).not.toContain("<maia-agent-memory");
    }).pipe(Effect.scoped),
);
