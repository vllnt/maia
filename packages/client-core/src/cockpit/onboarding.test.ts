import assert from "node:assert/strict";
import test from "node:test";

import { MaiaClientError } from "@maiaos/sdk";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import {
  scriptedClient,
  ScriptedRefusal,
  type ScriptedRequest,
} from "../testing/scripted-client.js";

import { makeOnboarding } from "./onboarding.js";

const at = "2026-10-02T10:00:00.000Z";
const later = "2099-01-01T00:00:00.000Z";
const digest = `sha256:${"a".repeat(64)}`;
const ended = "0e1c9f7a-1b2c-4d5e-8f90-1234567890ab";
const codex = "1e1c9f7a-1b2c-4d5e-8f90-1234567890ab";
const live = "2e1c9f7a-1b2c-4d5e-8f90-1234567890ab";
const loose = "3e1c9f7a-1b2c-4d5e-8f90-1234567890ab";
const repository = {
  branch: "main",
  gitCommonDirectory: "/work/app/.git",
  rootPath: "/work/app",
};

/** A Connection record as the Node sends it; the SDK decodes it. */
const connection = (
  executor: "claude-code" | "codex-cli",
  extra: Record<string, unknown> = {},
) => ({
  configRoot: { kind: "system-default" },
  connectionId: `connection_${executor.replace("-", "_")}`,
  createdAt: at,
  executor,
  limitedUntil: JSON.parse("null") as unknown,
  maxConcurrentSessions: 2,
  name: executor === "claude-code" ? "claude" : "codex",
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: at,
  ...extra,
});

/** The request a test expects to exist; failing fast keeps assertions exact. */
const nth = (calls: readonly ScriptedRequest[], index: number) => {
  const call = calls[index];
  assert.ok(call, `request ${String(index)} was not sent`);
  return call;
};

const parameter = (request: ScriptedRequest, name: string): unknown =>
  request.parameters !== null && typeof request.parameters === "object"
    ? Reflect.get(request.parameters, name)
    : undefined;
const text = (request: ScriptedRequest, name: string): string => {
  const value = parameter(request, name);
  return typeof value === "string" ? value : "";
};

const item = (
  nativeId: string,
  executor: "claude-code" | "codex-cli",
  liveness: "ended" | "live" | "unknown",
) => ({
  cwd: "/work/app",
  executor,
  lastActivityAt: at,
  liveness,
  livenessEvidence:
    liveness === "unknown" ? "no-process-evidence" : "no-pid-record",
  nativeId,
  orphaned: false,
  repository,
  sources: [executor === "claude-code" ? "claude" : "codex"],
});

/** A Node with one repository of three sessions and one gone directory. */
const scan = (request: ScriptedRequest, registered: boolean) => {
  const content = parameter(request, "includeContentFields") === true;
  const titled = (title: string) => (content ? { content: { title } } : {});
  return {
    groups: [
      {
        kind: "repository",
        lastActivityAt: at,
        ...(registered ? { registeredProjectId: "project_app" } : {}),
        repository,
        sessionCount: 3,
      },
      { cwd: "/gone", kind: "orphaned", lastActivityAt: at, sessionCount: 1 },
    ],
    groupsTruncated: false,
    includesContentFields: content,
    items: [
      { ...item(ended, "claude-code", "ended"), ...titled("Fix the build") },
      { ...item(codex, "codex-cli", "unknown"), ...titled("Refactor") },
      { ...item(live, "claude-code", "live"), ...titled("Running") },
      {
        cwd: "/gone",
        executor: "codex-cli",
        lastActivityAt: at,
        liveness: "unknown",
        livenessEvidence: "no-process-evidence",
        nativeId: loose,
        orphaned: true,
        sources: ["codex"],
        ...titled("Old"),
      },
    ],
    method: "discovery.sessions.list",
    since: at,
    sourceErrors: [],
    sources: ["claude", "codex"],
    summary: {
      bySource: { claude: 2, codex: 2 },
      excluded: { maiaOwned: 1, outsideRoots: 0, subagent: 0 },
      orphaned: 1,
      total: 4,
    },
  };
};

const receipt = (
  request: ScriptedRequest,
  method: string,
  target: { readonly id: string; readonly type: string },
) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: text(request, "commandId") || "command_adopt",
  createdAt: at,
  eventCursor: "1",
  method,
  receiptId: `receipt_${target.id}`,
  schemaVersion: 1,
  state: "succeeded",
  target,
  updatedAt: at,
});

const registered = (request: ScriptedRequest) => ({
  checkoutFolder: {
    baseRevision: "a".repeat(40),
    branch: "main",
    createdAt: at,
    dirty: false,
    headRevision: "a".repeat(40),
    id: "checkout_app",
    locationId: "location_app",
    mode: "canonical",
    ownership: { cleanup: "never", kind: "canonical" },
    repositoryId: "repository_app",
    revision: "1",
    role: "primary",
    schemaVersion: 1,
    state: "ready",
    updatedAt: at,
    workspaceId: "workspace_app",
  },
  delivery: "new",
  method: "project.register",
  project: {
    createdAt: at,
    id: "project_app",
    name: text(request, "name"),
    revision: "1",
    schemaVersion: 1,
    updatedAt: at,
  },
  receipt: receipt(request, "project.register", {
    id: "project_app",
    type: "project",
  }),
  repository: {
    createdAt: at,
    id: "repository_app",
    locationId: "location_app",
    name: text(request, "name"),
    projectId: "project_app",
    revision: "1",
    schemaVersion: 1,
    updatedAt: at,
    vcs: "git",
  },
  workspace: {
    createdAt: at,
    id: "workspace_app",
    kind: "local-main",
    name: "main",
    projectId: "project_app",
    revision: "1",
    schemaVersion: 1,
    state: "ready",
    updatedAt: at,
  },
});

const previewId = (nativeId: string) =>
  `adopt_${nativeId.replaceAll("-", "").padEnd(43, "p")}`;

const adoptPreview = (request: ScriptedRequest) => ({
  actorId: "actor_local_user",
  attestEnded: parameter(request, "attestEnded") === true,
  commandId: text(request, "commandId"),
  connectionId: "connection_claude_code",
  executor: text(request, "executor"),
  expiresAt: later,
  inputDigest: digest,
  issuedAt: at,
  lastActivityAt: at,
  liveness: "ended",
  livenessEvidence: "no-pid-record",
  method: "session.adopt.preview",
  nativeId: text(request, "nativeId"),
  previewId: previewId(text(request, "nativeId")),
  projectId: "project_app",
  workingDirectory: "/work/app",
  workingDirectoryOrigin: "original",
  workspaceId: text(request, "workspaceId"),
});

const adopted = (request: ScriptedRequest, delivery = "new") => ({
  actorId: "actor_local_user",
  adoption: {
    connectionId: "connection_claude_code",
    executor: "claude-code",
    nativeId: ended,
    workingDirectory: "/work/app",
    workingDirectoryOrigin: "original",
  },
  commandId: "command_adopt",
  delivery,
  inputDigest: digest,
  method: "session.adopt.confirm",
  receipt: receipt(request, "session.adopt.confirm", {
    id: "session_adopted",
    type: "session",
  }),
  session: {
    createdAt: at,
    executor: { connectionId: "connection_claude_code", kind: "claude-code" },
    id: "session_adopted",
    projectId: "project_app",
    revision: "1",
    schemaVersion: 4,
    state: "stopped",
    updatedAt: at,
    workspaceId: "workspace_app",
    workspaceRevision: "1",
  },
});

type Handler = (request: ScriptedRequest) => Effect.Effect<unknown, unknown>;

/** A scripted Node: it records every request and refuses unknown methods. */
const node = (handlers: Record<string, Handler>) => {
  const calls: ScriptedRequest[] = [];
  const client = scriptedClient((request) => {
    calls.push(request);
    const handler = handlers[request.method];
    return handler === undefined
      ? Effect.fail(
          new ScriptedRefusal({
            code: "command_not_implemented",
            message: "Not scripted.",
          }),
        )
      : handler(request);
  });
  return { calls, client };
};

const workspaces = () =>
  Effect.succeed({
    items: [
      {
        createdAt: at,
        id: "workspace_app",
        kind: "local-main",
        name: "main",
        projectId: "project_app",
        revision: "1",
        schemaVersion: 1,
        state: "ready",
        updatedAt: at,
      },
    ],
    method: "workspace.list",
  });

const accountsOf = (items: readonly unknown[]) =>
  Effect.gen(function* () {
    const fake = node({
      ["connection.list"]: () =>
        Effect.succeed({ items, method: "connection.list" }),
    });
    const onboarding = yield* makeOnboarding(fake.client);
    yield* onboarding.refreshAccounts;
    const { accounts } = yield* onboarding.current;
    assert.equal(accounts.status, "ready");
    return accounts.status === "ready" ? accounts.value : [];
  });

void test("accounts come from the Node's Connection records alone", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const accounts = yield* accountsOf([
        connection("claude-code", { usage: { checkedAt: at, windows: [] } }),
        connection("codex-cli", {
          configRoot: { kind: "maia-managed", path: "/home/maia/codex-1" },
          usage: {
            checkedAt: at,
            unavailable: { reason: "signed_out" },
            windows: [],
          },
        }),
      ]);
      assert.deepEqual(
        accounts.map((account) => [
          account.label,
          account.signIn,
          account.hasSystemDefault,
          account.loginCommand,
        ]),
        [
          ["Claude Code", "signed-in", true, "maia login claude"],
          ["Codex", "signed-out", false, "maia login codex"],
        ],
      );
      assert.equal(
        accounts[1]?.systemDefaultCommand,
        "maia connection create --name codex --harness codex-cli --root system-default",
      );
      const unchecked = yield* accountsOf([connection("codex-cli")]);
      assert.deepEqual(
        unchecked.map(({ signIn }) => signIn),
        ["none", "unchecked"],
      );
    }),
  ));

void test("a scan reads metadata only until a person asks for titles", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fake = node({
        ["discovery.sessions.list"]: (request) =>
          Effect.succeed(scan(request, false)),
      });
      const onboarding = yield* makeOnboarding(fake.client);
      yield* onboarding.scan(false);
      assert.equal(
        parameter(nth(fake.calls, 0), "includeContentFields"),
        undefined,
      );
      const state = yield* onboarding.current;
      assert.equal(state.discovery.status, "ready");
      if (state.discovery.status !== "ready") return;
      const [app, gone] = state.discovery.value.projects;
      assert.deepEqual(
        [app?.name, app?.path, app?.sessionCount, app?.counts],
        ["app", "/work/app", 3, { ended: 1, live: 1, orphaned: 0, unknown: 1 }],
      );
      assert.deepEqual(
        app?.sessions.map((session) => [session.adoptability, session.title]),
        [
          ["no-project", undefined],
          ["no-project", undefined],
          ["live", undefined],
        ],
      );
      assert.deepEqual(
        [gone?.kind, gone?.counts.orphaned, gone?.sessions.length],
        ["orphaned", 1, 1],
      );
      yield* onboarding.scan(true);
      assert.equal(parameter(nth(fake.calls, 1), "includeContentFields"), true);
      const titled = yield* onboarding.current;
      assert.equal(
        titled.discovery.status === "ready" &&
          titled.discovery.value.projects[0]?.sessions[0]?.title,
        "Fix the build",
      );
    }),
  ));

void test("registering a repository sends project.register and scans again", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const projects = { registered: false };
      const fake = node({
        ["discovery.sessions.list"]: (request) =>
          Effect.succeed(scan(request, projects.registered)),
        ["project.register"]: (request) =>
          Effect.sync(() => {
            projects.registered = true;
            return registered(request);
          }),
      });
      const onboarding = yield* makeOnboarding(fake.client);
      yield* onboarding.scan(false);
      yield* onboarding.register([
        "repository:/work/app/.git",
        "orphaned:/gone",
      ]);
      const registerCall = nth(
        fake.calls.filter((call) => call.method === "project.register"),
        0,
      );
      assert.deepEqual(
        [text(registerCall, "name"), text(registerCall, "rootPath")],
        ["app", "/work/app"],
      );
      assert.deepEqual(
        fake.calls.map((call) => call.method),
        [
          "discovery.sessions.list",
          "project.register",
          "discovery.sessions.list",
        ],
      );
      const state = yield* onboarding.current;
      assert.deepEqual(
        state.registrations.map((entry) => [entry.stage, entry.projectId]),
        [["registered", "project_app"]],
      );
      assert.equal(
        state.discovery.status === "ready" &&
          state.discovery.value.projects[0]?.sessions[0]?.adoptability,
        "ready",
      );
    }),
  ));

void test("adoption previews each choice and confirms one sheet at a time with receipts and refusals", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fake = node({
        ["connection.list"]: () =>
          Effect.succeed({
            items: [connection("claude-code")],
            method: "connection.list",
          }),
        ["discovery.sessions.list"]: (request) =>
          Effect.succeed(scan(request, true)),
        ["session.adopt.confirm"]: (request) =>
          text(request, "previewId") === previewId(ended)
            ? Effect.succeed(adopted(request))
            : Effect.fail(
                new ScriptedRefusal({
                  code: "adoption_refused",
                  message:
                    "Adoption needs a system-default codex-cli Connection.",
                }),
              ),
        ["session.adopt.preview"]: (request) =>
          Effect.succeed(adoptPreview(request)),
        ["workspace.list"]: workspaces,
      });
      const onboarding = yield* makeOnboarding(fake.client);
      yield* onboarding.refreshAccounts;
      yield* onboarding.scan(false);
      yield* onboarding.previewAdoptions([
        { attestEnded: false, key: `claude-code:${ended}` },
        { attestEnded: false, key: `codex-cli:${codex}` },
        { attestEnded: true, key: `codex-cli:${codex}` },
        { attestEnded: false, key: `claude-code:${live}` },
      ]);
      const previews = fake.calls.filter(
        (call) => call.method === "session.adopt.preview",
      );
      // The live session and the unattested Codex thread are never previewed.
      assert.deepEqual(
        previews.map((call) => [
          text(call, "nativeId"),
          parameter(call, "attestEnded"),
          text(call, "workspaceId"),
        ]),
        [
          [ended, undefined, "workspace_app"],
          [codex, true, "workspace_app"],
        ],
      );
      const commandIds = previews.map((call) => text(call, "commandId"));
      assert.equal(new Set(commandIds).size, 2);
      assert.equal(
        fake.calls.some((call) => call.method === "session.adopt.confirm"),
        false,
      );
      yield* onboarding.confirmAdoptions;
      const state = yield* onboarding.current;
      assert.deepEqual(
        state.adoptions.map((entry) => [
          entry.stage,
          entry.adopted?.receipt.receiptId,
          entry.error?.detail,
          entry.nextStep,
        ]),
        [
          ["adopted", "receipt_session_adopted", undefined, undefined],
          [
            "refused",
            undefined,
            "Adoption needs a system-default codex-cli Connection.",
            "maia connection create --name codex --harness codex-cli --root system-default",
          ],
        ],
      );
      assert.deepEqual(
        fake.calls
          .filter((call) => call.method === "session.adopt.confirm")
          .map((call) => call.parameters),
        [{ previewId: previewId(ended) }, { previewId: previewId(codex) }],
      );
    }),
  ));

void test("a native session a Maia Session already adopted is refused at preview, with nothing to confirm", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fake = node({
        ["discovery.sessions.list"]: (request) =>
          Effect.succeed(scan(request, true)),
        ["session.adopt.preview"]: (request) =>
          Effect.succeed({
            alreadyAdopted: { sessionId: "session_holder" },
            executor: text(request, "executor"),
            method: "session.adopt.preview",
            nativeId: text(request, "nativeId"),
          }),
        ["workspace.list"]: workspaces,
      });
      const onboarding = yield* makeOnboarding(fake.client);
      yield* onboarding.scan(false);
      yield* onboarding.previewAdoptions([
        { attestEnded: false, key: `claude-code:${ended}` },
      ]);
      const state = yield* onboarding.current;
      assert.deepEqual(
        state.adoptions.map((entry) => [entry.stage, entry.error?.detail]),
        [
          [
            "refused",
            "Maia Session session_holder already adopted this session.",
          ],
        ],
      );
    }),
  ));

void test("a declined sheet stops the batch and sends nothing more", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fake = node({
        ["discovery.sessions.list"]: (request) =>
          Effect.succeed(scan(request, true)),
        ["session.adopt.confirm"]: () =>
          Effect.fail(
            Object.assign(new Error("declined"), {
              reason: "confirmation_declined",
            }),
          ),
        ["session.adopt.preview"]: (request) =>
          Effect.succeed(adoptPreview(request)),
        ["workspace.list"]: workspaces,
      });
      const onboarding = yield* makeOnboarding(fake.client);
      yield* onboarding.scan(false);
      yield* onboarding.previewAdoptions([
        { attestEnded: false, key: `claude-code:${ended}` },
        { attestEnded: true, key: `codex-cli:${codex}` },
      ]);
      yield* onboarding.confirmAdoptions;
      const state = yield* onboarding.current;
      assert.deepEqual(
        state.adoptions.map((entry) => entry.stage),
        // The SDK keeps a declined sheet apart from a lost answer.
        ["declined", "previewed"],
      );
      assert.equal(
        fake.calls.filter((call) => call.method === "session.adopt.confirm")
          .length,
        1,
      );
    }),
  ));

void test("an unanswered confirmation is unknown and the retry reuses its preview", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const answered = { value: false };
      const hold = yield* Deferred.make<boolean>();
      const fake = node({
        ["discovery.sessions.list"]: (request) =>
          Effect.succeed(scan(request, true)),
        ["session.adopt.confirm"]: (request) =>
          answered.value
            ? Effect.succeed(adopted(request, "duplicate"))
            : Deferred.await(hold).pipe(Effect.as(adopted(request))),
        ["session.adopt.preview"]: (request) =>
          Effect.succeed(adoptPreview(request)),
        ["workspace.list"]: workspaces,
      });
      const onboarding = yield* makeOnboarding(fake.client);
      yield* onboarding.scan(false);
      yield* onboarding.previewAdoptions([
        { attestEnded: false, key: `claude-code:${ended}` },
      ]);
      const confirming = yield* Effect.forkChild(onboarding.confirmAdoptions);
      yield* TestClock.adjust("151 seconds");
      yield* Fiber.join(confirming);
      const waited = yield* onboarding.current;
      assert.deepEqual(
        [waited.adoptions[0]?.stage, waited.adoptions[0]?.error?.reason],
        ["unknown", "outcome_unknown"],
      );
      answered.value = true;
      yield* onboarding.confirmAdoptions;
      const settled = yield* onboarding.current;
      assert.deepEqual(
        [settled.adoptions[0]?.stage, settled.adoptions[0]?.adopted?.delivery],
        ["adopted", "duplicate"],
      );
      assert.deepEqual(
        fake.calls
          .filter((call) => call.method === "session.adopt.confirm")
          .map((call) => call.parameters),
        [{ previewId: previewId(ended) }, { previewId: previewId(ended) }],
      );
    }).pipe(Effect.provide(TestClock.layer())),
  ));

void test("one step runs at a time: a second answers false and changes nothing", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const hold = yield* Deferred.make<boolean>();
      const fake = node({
        ["discovery.sessions.list"]: (request) =>
          Deferred.await(hold).pipe(Effect.as(scan(request, false))),
      });
      const onboarding = yield* makeOnboarding(fake.client);
      const first = yield* Effect.forkChild(onboarding.scan(false));
      yield* Effect.yieldNow;
      assert.equal((yield* onboarding.current).busy, true);
      assert.equal(
        yield* onboarding.register(["repository:/work/app/.git"]),
        false,
      );
      assert.equal(yield* onboarding.confirmAdoptions, false);
      yield* Deferred.succeed(hold, true);
      assert.equal(yield* Fiber.join(first), true);
      const state = yield* onboarding.current;
      assert.equal(state.busy, false);
      assert.deepEqual(
        fake.calls.map((call) => call.method),
        ["discovery.sessions.list"],
      );
    }),
  ));

void test("a lapsed preview opens no sheet and asks for a new preview", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fake = node({
        ["discovery.sessions.list"]: (request) =>
          Effect.succeed(scan(request, true)),
        ["session.adopt.preview"]: (request) =>
          Effect.succeed(adoptPreview(request)),
        ["workspace.list"]: workspaces,
      });
      const onboarding = yield* makeOnboarding(fake.client);
      yield* onboarding.scan(false);
      yield* onboarding.previewAdoptions([
        { attestEnded: false, key: `claude-code:${ended}` },
      ]);
      yield* TestClock.setTime(Date.parse(later));
      yield* onboarding.confirmAdoptions;
      const state = yield* onboarding.current;
      assert.equal(state.adoptions[0]?.stage, "expired");
      assert.equal(
        fake.calls.some((call) => call.method === "session.adopt.confirm"),
        false,
      );
    }).pipe(Effect.provide(TestClock.layer())),
  ));

void test("a busy sheet keeps the preview for another try and stops the batch", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fake = node({
        ["discovery.sessions.list"]: (request) =>
          Effect.succeed(scan(request, true)),
        ["session.adopt.confirm"]: () =>
          Effect.fail(
            new MaiaClientError("saturated", "Sheet already open.", {
              cause: { reason: "confirmation_unavailable" },
            }),
          ),
        ["session.adopt.preview"]: (request) =>
          Effect.succeed(adoptPreview(request)),
        ["workspace.list"]: workspaces,
      });
      const onboarding = yield* makeOnboarding(fake.client);
      yield* onboarding.scan(false);
      yield* onboarding.previewAdoptions([
        { attestEnded: false, key: `claude-code:${ended}` },
        { attestEnded: true, key: `codex-cli:${codex}` },
      ]);
      yield* onboarding.confirmAdoptions;
      const state = yield* onboarding.current;
      assert.deepEqual(
        state.adoptions.map((entry) => [entry.stage, entry.error?.reason]),
        [
          ["previewed", "sheet_busy"],
          ["previewed", undefined],
        ],
      );
    }),
  ));

void test("an uncertain registration retries with the same command ID", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const answers = { lost: true };
      const fake = node({
        ["discovery.sessions.list"]: (request) =>
          Effect.succeed(scan(request, false)),
        ["project.register"]: (request) =>
          answers.lost
            ? Effect.sync(() => {
                answers.lost = false;
              }).pipe(Effect.andThen(Effect.fail(new Error("socket closed"))))
            : Effect.succeed(registered(request)),
      });
      const onboarding = yield* makeOnboarding(fake.client);
      yield* onboarding.scan(false);
      yield* onboarding.register(["repository:/work/app/.git"]);
      assert.equal(
        (yield* onboarding.current).registrations[0]?.stage,
        "unknown",
      );
      yield* onboarding.register(["repository:/work/app/.git"]);
      assert.equal(
        (yield* onboarding.current).registrations[0]?.stage,
        "registered",
      );
      const ids = fake.calls
        .filter((call) => call.method === "project.register")
        .map((call) => text(call, "commandId"));
      assert.equal(ids.length, 2);
      assert.equal(ids[0], ids[1]);
    }),
  ));
