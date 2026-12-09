import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import * as Effect from "effect/Effect";
import { constVoid } from "effect/Function";
import * as Option from "effect/Option";

import { type CliIo, makeCli } from "../index.js";
import {
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

const at = "2026-11-03T12:00:00.000Z";
const sessionId = `session_${"c".repeat(32)}`;
const DIGEST = `sha256:${"a".repeat(64)}`;
const TEXT = "Ship the goal slice.\n";
const NEXT_TEXT = "Ship the goal slice, then the CLI.\n";

/** The protocol's absent value, taken from `Option` so no `null` literal appears. */
const NONE = Option.getOrNull(Option.none());

type Line = {
  readonly done: null | {
    readonly at: string;
    readonly by: string;
    readonly evidence: string;
  };
  readonly line: number;
  readonly run?: string;
  readonly text: string;
};

type Goal = {
  readonly budget: null | {
    readonly limit: number;
    readonly unit: "turns";
    readonly used: number;
  };
  readonly digest: string;
  readonly dod: readonly Line[];
  readonly revision: string;
  readonly sessionId: string;
  readonly setAt: string;
  readonly state: string;
  readonly text: string;
  readonly version: number;
};

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;
const textField = (value: unknown, name: string): string => {
  const found = field(value, name);
  return typeof found === "string" ? found : "";
};

const receiptOf = (method: string, commandId: string, revision: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: revision,
  commandId,
  createdAt: at,
  eventCursor: "3",
  method,
  receiptId: "receipt_goal1",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: sessionId, type: "session-goal" },
  updatedAt: at,
});

const failure = (code: string, message: string, retryable = false) =>
  ({ error: { code, message, retryable }, ok: false }) as const;

/** The lines a set or an update names, numbered from 1 and open. */
const numbered = (dod: readonly unknown[]): readonly Line[] =>
  dod.map((line, index) => ({
    done: NONE,
    line: index + 1,
    ...(line as { readonly run?: string; readonly text: string }),
  }));

/**
 * A Node that keeps one Session's goal as the protocol says: a set needs no
 * goal, an update and a clear need one at the revision they name, and each
 * change advances the record's revision. `afterShow` is a change another
 * person makes between this client's read and its next request.
 */
const goalNode = (
  start: { goal: Goal | null; revision: null | string },
  afterShow: (state: typeof start) => void = constVoid,
) => {
  const state = { ...start };
  const advance = () => String(Number(state.revision ?? "0") + 1);
  const apply = (change: null | Partial<Goal>): void => {
    state.revision = advance();
    state.goal =
      change === null
        ? NONE
        : {
            budget: NONE,
            digest: DIGEST,
            dod: [],
            setAt: at,
            state: "active",
            text: "",
            version: 1,
            ...state.goal,
            ...change,
            revision: state.revision,
            sessionId,
          };
  };
  /** What a change of `method` does to the goal; a mark fills its line with the evidence. */
  const changeOf = (
    method: string,
    parameters: unknown,
  ): null | Partial<Goal> => {
    if (method === "goal.update") {
      const dod = field(parameters, "dod");
      const text = field(parameters, "text");
      return {
        ...(typeof text === "string" ? { text } : {}),
        ...(Array.isArray(dod) ? { dod: numbered(dod) } : {}),
        version: (state.goal?.version ?? 0) + 1,
      };
    }
    if (method === "goal.transition")
      return { state: textField(parameters, "state") };
    if (method !== "goal.mark") return NONE;
    const line = field(parameters, "line");
    return {
      dod: (state.goal?.dod ?? []).map((entry) =>
        entry.line === line
          ? {
              ...entry,
              done: {
                at,
                by: "actor_local_user",
                evidence: textField(parameters, "evidence"),
              },
            }
          : entry,
      ),
    };
  };
  const answer = (payload: unknown): ScriptedAnswer => {
    const parameters = field(payload, "parameters");
    const method = textField(payload, "method");
    const commandId = textField(parameters, "commandId");
    const text = textField(parameters, "text");
    const expectedRevision = textField(parameters, "expectedRevision");
    if (method === "goal.show") {
      const result = { ...state, method, sessionId };
      afterShow(state);
      return { ok: true, result };
    }
    if (method === "goal.set") {
      if (state.goal !== null)
        return failure(
          "storage_conflict",
          "The Session already has a goal; use goal update.",
        );
      const dod = field(parameters, "dod");
      const budget = field(parameters, "budget");
      apply({
        budget:
          budget === undefined
            ? NONE
            : { ...(budget as Goal["budget"] & object), used: 0 },
        dod: Array.isArray(dod) ? numbered(dod) : [],
        state: "active",
        text,
      });
      return {
        ok: true,
        result: {
          commandId,
          delivery: "new",
          goal: state.goal,
          method,
          receipt: receiptOf(method, commandId, state.revision ?? ""),
        },
      };
    }
    if (state.goal === null)
      return failure("resource_not_found", "The Session has no goal.");
    if (expectedRevision !== state.revision)
      return failure(
        "storage_conflict",
        `The goal is at revision ${state.revision ?? ""}, not ${expectedRevision}.`,
        true,
      );
    apply(changeOf(method, parameters));
    return {
      ok: true,
      result:
        method === "goal.clear"
          ? {
              commandId,
              delivery: "new",
              expectedRevision,
              method,
              receipt: receiptOf(method, commandId, state.revision ?? ""),
              revision: state.revision,
              sessionId,
            }
          : {
              commandId,
              delivery: "new",
              expectedRevision,
              goal: state.goal,
              method,
              receipt: receiptOf(method, commandId, state.revision ?? ""),
            },
    };
  };
  return { answer, state };
};

const goalAt = (revision: string, text = TEXT): Goal => ({
  budget: NONE,
  digest: DIGEST,
  dod: [],
  revision,
  sessionId,
  setAt: at,
  state: "active",
  text,
  version: 1,
});

type FixtureOptions = {
  readonly input?: string;
  readonly stdinIsTerminal?: boolean;
};

const fixture = (
  answer: (payload: unknown) => ScriptedAnswer,
  { input = TEXT, stdinIsTerminal }: FixtureOptions = {},
) => {
  const requests: unknown[] = [];
  const stdinRequests: unknown[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => {
      stderr.push(text);
    },
    stdin: (request) => {
      stdinRequests.push(request);
      return Effect.succeed(input);
    },
    ...(stdinIsTerminal === undefined ? {} : { stdinIsTerminal }),
    stdout: (text) => {
      stdout.push(text);
    },
  };
  const cli = makeCli(
    scriptedDependencies(
      scriptedConnector(
        scriptedConnection(scriptedTransport(answer, requests)),
      ),
      NO_REMOTE_NODES,
    ),
  );
  return {
    methods: () => requests.map((payload) => textField(payload, "method")),
    requests,
    run: (argv: readonly string[]) => Effect.runPromise(cli(argv, "0.0.0", io)),
    stderr: () => stderr.join(""),
    stdinRequests,
    stdout: () => stdout.join(""),
  };
};

const withFile = async (
  content: string | Uint8Array,
  use: (path: string) => Promise<void>,
): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), "maia-goal-"));
  try {
    const path = join(directory, "goal.md");
    await writeFile(path, content);
    await use(path);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
};

const parameters = (request: unknown) => field(request, "parameters");
const COMMAND = ["--command-id", "command_goal1"] as const;
const GENERATED_ID = /^command_[0-9a-f]{32}$/u;
const NO_GOAL = { goal: NONE, revision: NONE } as const;

void test("goal set reads the text from --file, exactly as written, and prints one line", async () => {
  await withFile(TEXT, async (path) => {
    const node = goalNode(NO_GOAL);
    const output = fixture(node.answer);
    assert.equal(
      await output.run(["goal", "set", sessionId, "--file", path, ...COMMAND]),
      0,
    );
    assert.deepEqual(output.requests, [
      {
        method: "goal.set",
        parameters: { commandId: "command_goal1", sessionId, text: TEXT },
      },
    ]);
    assert.equal(
      output.stdout(),
      `${sessionId}\trevision 1\tactive\t${DIGEST}\treceipt_goal1\tnew\n`,
    );
    assert.deepEqual(output.stdinRequests, []);
  });
});

void test("goal set --json prints the SDK result in one compact line", async () => {
  await withFile(TEXT, async (path) => {
    const output = fixture(goalNode(NO_GOAL).answer);
    assert.equal(
      await output.run([
        "--json",
        "goal",
        "set",
        sessionId,
        "--file",
        path,
        ...COMMAND,
      ]),
      0,
    );
    const lines = output.stdout().split("\n");
    assert.equal(lines.length, 2);
    assert.deepEqual(JSON.parse(lines[0] ?? ""), {
      ok: true,
      result: {
        command: "goal.set",
        result: {
          commandId: "command_goal1",
          delivery: "new",
          goal: goalAt("1"),
          method: "goal.set",
          receipt: receiptOf("goal.set", "command_goal1", "1"),
        },
      },
    });
    assert.equal(output.stderr(), "");
  });
});

void test("goal set reads piped standard input, and --file - names it", async () => {
  const piped = fixture(goalNode(NO_GOAL).answer, {
    input: NEXT_TEXT,
    stdinIsTerminal: false,
  });
  assert.equal(await piped.run(["goal", "set", sessionId, ...COMMAND]), 0);
  assert.equal(textField(parameters(piped.requests[0]), "text"), NEXT_TEXT);
  assert.equal(piped.stdinRequests.length, 1);
  const named = fixture(goalNode(NO_GOAL).answer, { input: NEXT_TEXT });
  assert.equal(
    await named.run(["goal", "set", sessionId, "--file", "-", ...COMMAND]),
    0,
  );
  assert.equal(textField(parameters(named.requests[0]), "text"), NEXT_TEXT);
  const onTerminal = fixture(goalNode(NO_GOAL).answer, {
    input: NEXT_TEXT,
    stdinIsTerminal: true,
  });
  assert.equal(
    await onTerminal.run(["goal", "set", sessionId, "--file", "-", ...COMMAND]),
    0,
  );
  assert.equal(onTerminal.stdinRequests.length, 1);
});

void test("goal set and goal update never prompt: a terminal and no --file is a usage error before any request", async () => {
  await Promise.all(
    [
      ["goal", "set", sessionId],
      ["goal", "update", sessionId],
      ["goal", "update", sessionId, "--expected-revision", "1"],
    ].map(async (argv) => {
      const output = fixture(
        goalNode({ goal: goalAt("1"), revision: "1" }).answer,
        {
          stdinIsTerminal: true,
        },
      );
      assert.equal(await output.run(argv), 64, argv.join(" "));
      assert.deepEqual(output.requests, []);
      assert.deepEqual(output.stdinRequests, []);
      assert.match(output.stderr(), /--file/u);
      assert.match(output.stderr(), /standard input/u);
    }),
  );
});

void test("a --file that is missing, a directory or not UTF-8 is a usage error that names no path", async () => {
  const missing = fixture(goalNode(NO_GOAL).answer);
  const path = join(tmpdir(), "maia-goal-absent", "goal.md");
  assert.equal(
    await missing.run(["goal", "set", sessionId, "--file", path]),
    64,
  );
  assert.match(missing.stderr(), /--file/u);
  assert.equal(missing.stderr().includes(path), false);
  const directory = fixture(goalNode(NO_GOAL).answer);
  assert.equal(
    await directory.run(["goal", "set", sessionId, "--file", tmpdir()]),
    64,
  );
  await withFile(Uint8Array.of(255, 254, 65), async (binary) => {
    const output = fixture(goalNode(NO_GOAL).answer);
    assert.equal(
      await output.run(["goal", "set", sessionId, "--file", binary]),
      64,
    );
    assert.match(output.stderr(), /UTF-8/u);
    assert.deepEqual(output.requests, []);
  });
  assert.deepEqual([...missing.requests, ...directory.requests], []);
});

void test("goal set refuses empty, whitespace-only and oversized text before any request", async () => {
  await Promise.all(
    ["", " \n\t ", "x".repeat(131_073)].map(async (input) => {
      const output = fixture(goalNode(NO_GOAL).answer, {
        input,
        stdinIsTerminal: false,
      });
      assert.equal(await output.run(["goal", "set", sessionId]), 64);
      assert.deepEqual(output.requests, []);
      assert.match(output.stderr(), /goal text/u);
    }),
  );
});

void test("goal set on a Session that has a goal reports the Node's conflict and points at goal update", async () => {
  const output = fixture(
    goalNode({ goal: goalAt("1"), revision: "1" }).answer,
    {
      stdinIsTerminal: false,
    },
  );
  assert.equal(await output.run(["goal", "set", sessionId, ...COMMAND]), 70);
  assert.match(output.stderr(), /already has a goal; use goal update/u);
  assert.equal(output.stderr().includes("goal show"), false);
});

void test("goal set maps an unknown Session to resource_not_found, exit 66", async () => {
  const output = fixture(
    () => failure("resource_not_found", "No such Session."),
    { stdinIsTerminal: false },
  );
  assert.equal(await output.run(["--json", "goal", "set", sessionId]), 66);
  assert.deepEqual(JSON.parse(output.stderr()), {
    error: {
      code: "resource_not_found",
      message: "No such Session.",
      retryable: false,
    },
    ok: false,
  });
  assert.equal(output.stdout(), "");
});

void test("goal set makes a command ID when none is given, so a retry can name it", async () => {
  const output = fixture(goalNode(NO_GOAL).answer, { stdinIsTerminal: false });
  assert.equal(await output.run(["goal", "set", sessionId]), 0);
  assert.match(
    textField(parameters(output.requests[0]), "commandId"),
    GENERATED_ID,
  );
});

void test("goal show prints the text with its revision, digest and time, control characters made harmless", async () => {
  const text = "Line one\nLine two\u001B[31m\n";
  const output = fixture(
    goalNode({ goal: goalAt("3", text), revision: "3" }).answer,
  );
  assert.equal(await output.run(["goal", "show", sessionId]), 0);
  assert.deepEqual(output.requests, [
    { method: "goal.show", parameters: { sessionId } },
  ]);
  assert.equal(
    output.stdout(),
    `Revision: 3\nVersion:  1\nState:    active\nDigest:   ${DIGEST}\nSet:      ${at}\n\nLine one\nLine two\uFFFD[31m\n`,
  );
});

void test("goal show says there is no goal, before and after a clear, and --json keeps the revision", async () => {
  const never = fixture(goalNode(NO_GOAL).answer);
  assert.equal(await never.run(["goal", "show", sessionId]), 0);
  assert.equal(never.stdout(), "No goal.\n");
  const cleared = fixture(goalNode({ goal: NONE, revision: "4" }).answer);
  assert.equal(await cleared.run(["--json", "goal", "show", sessionId]), 0);
  assert.deepEqual(JSON.parse(cleared.stdout()), {
    ok: true,
    result: {
      command: "goal.show",
      result: { goal: NONE, method: "goal.show", revision: "4", sessionId },
    },
  });
});

void test("goal show --json prints the goal as the SDK returns it", async () => {
  const output = fixture(goalNode({ goal: goalAt("2"), revision: "2" }).answer);
  assert.equal(await output.run(["--json", "goal", "show", sessionId]), 0);
  assert.deepEqual(JSON.parse(output.stdout()), {
    ok: true,
    result: {
      command: "goal.show",
      result: {
        goal: goalAt("2"),
        method: "goal.show",
        revision: "2",
        sessionId,
      },
    },
  });
});

void test("goal show maps an unknown Session to resource_not_found, exit 66", async () => {
  const output = fixture(() =>
    failure("resource_not_found", "No such Session."),
  );
  assert.equal(await output.run(["goal", "show", sessionId]), 66);
  assert.match(output.stderr(), /No such Session/u);
});

void test("goal update without --expected-revision reads the current revision, then replaces at it", async () => {
  await withFile(NEXT_TEXT, async (path) => {
    const node = goalNode({ goal: goalAt("2"), revision: "2" });
    const output = fixture(node.answer);
    assert.equal(
      await output.run(["goal", "update", sessionId, "--file", path]),
      0,
    );
    const commandId = textField(parameters(output.requests[1]), "commandId");
    assert.match(commandId, GENERATED_ID);
    assert.deepEqual(output.requests, [
      { method: "goal.show", parameters: { sessionId } },
      {
        method: "goal.update",
        parameters: {
          commandId,
          expectedRevision: "2",
          sessionId,
          text: NEXT_TEXT,
        },
      },
    ]);
    assert.equal(
      output.stdout(),
      `${sessionId}\trevision 3\tactive\t${DIGEST}\treceipt_goal1\tnew\n`,
    );
    assert.equal(node.state.goal?.text, NEXT_TEXT);
  });
});

void test("goal update --expected-revision skips the read and sends that revision", async () => {
  const output = fixture(
    goalNode({ goal: goalAt("2"), revision: "2" }).answer,
    { input: NEXT_TEXT, stdinIsTerminal: false },
  );
  assert.equal(
    await output.run([
      "--json",
      "goal",
      "update",
      sessionId,
      "--expected-revision",
      "2",
      ...COMMAND,
    ]),
    0,
  );
  assert.deepEqual(output.methods(), ["goal.update"]);
  assert.equal(
    textField(parameters(output.requests[0]), "expectedRevision"),
    "2",
  );
  const result = JSON.parse(output.stdout());
  assert.equal(result.result.command, "goal.update");
  assert.equal(result.result.result.expectedRevision, "2");
  assert.equal(result.result.result.goal.revision, "3");
});

void test("goal update with a stale --expected-revision exits with the conflict and tells the person to run goal show", async () => {
  const output = fixture(
    goalNode({ goal: goalAt("3"), revision: "3" }).answer,
    { input: NEXT_TEXT, stdinIsTerminal: false },
  );
  assert.equal(
    await output.run(["goal", "update", sessionId, "--expected-revision", "2"]),
    75,
  );
  assert.match(output.stderr(), /The goal is at revision 3, not 2\./u);
  assert.match(output.stderr(), new RegExp(`maia goal show ${sessionId}`, "u"));
  assert.equal(output.stdout(), "");
  const json = fixture(goalNode({ goal: goalAt("3"), revision: "3" }).answer, {
    input: NEXT_TEXT,
    stdinIsTerminal: false,
  });
  assert.equal(
    await json.run([
      "--json",
      "goal",
      "update",
      sessionId,
      "--expected-revision",
      "2",
    ]),
    75,
  );
  const line: unknown = JSON.parse(json.stderr());
  const error = field(line, "error");
  assert.equal(field(line, "ok"), false);
  assert.equal(field(error, "code"), "storage_conflict");
  assert.match(textField(error, "message"), /maia goal show/u);
});

void test("goal update refuses a goal changed between its read and its change", async () => {
  const node = goalNode({ goal: goalAt("2"), revision: "2" }, (state) => {
    state.goal = goalAt("3", "Someone else's goal.\n");
    state.revision = "3";
  });
  const output = fixture(node.answer, {
    input: NEXT_TEXT,
    stdinIsTerminal: false,
  });
  assert.equal(await output.run(["goal", "update", sessionId]), 75);
  assert.deepEqual(output.methods(), ["goal.show", "goal.update"]);
  assert.equal(node.state.goal?.text, "Someone else's goal.\n");
  assert.match(output.stderr(), /maia goal show/u);
});

void test("goal update and goal clear on a Session without a goal answer resource_not_found, never a change", async () => {
  const cases = [NO_GOAL, { goal: NONE, revision: "4" }].flatMap((state) =>
    [
      ["goal", "update", sessionId],
      ["goal", "clear", sessionId],
    ].map((argv) => ({ argv, state })),
  );
  await Promise.all(
    cases.map(async ({ argv, state }) => {
      const output = fixture(goalNode(state).answer, {
        input: NEXT_TEXT,
        stdinIsTerminal: false,
      });
      assert.equal(await output.run(argv), 66, argv.join(" "));
      assert.match(output.stderr(), /The Session has no goal\./u);
      assert.deepEqual(output.methods(), ["goal.show"]);
    }),
  );
  const named = fixture(goalNode(NO_GOAL).answer, {
    input: NEXT_TEXT,
    stdinIsTerminal: false,
  });
  assert.equal(
    await named.run(["goal", "update", sessionId, "--expected-revision", "1"]),
    66,
  );
  assert.match(named.stderr(), /The Session has no goal\./u);
});

void test("goal update and goal clear refuse --command-id without --expected-revision before any request", async () => {
  await withFile(NEXT_TEXT, async (path) => {
    await Promise.all(
      [
        ["goal", "update", sessionId, "--file", path, ...COMMAND],
        ["goal", "clear", sessionId, ...COMMAND],
      ].map(async (argv) => {
        const output = fixture(
          goalNode({ goal: goalAt("1"), revision: "1" }).answer,
          { stdinIsTerminal: false },
        );
        assert.equal(await output.run(argv), 64, argv[1]);
        assert.deepEqual(output.requests, [], argv[1]);
        assert.match(
          output.stderr(),
          /'--command-id' needs '--expected-revision' with the revision of the first attempt/u,
        );
      }),
    );
  });
});

void test("goal clear without --expected-revision reads the current revision, then clears at it", async () => {
  const node = goalNode({ goal: goalAt("5"), revision: "5" });
  const output = fixture(node.answer);
  assert.equal(await output.run(["goal", "clear", sessionId]), 0);
  const commandId = textField(parameters(output.requests[1]), "commandId");
  assert.match(commandId, GENERATED_ID);
  assert.deepEqual(output.requests, [
    { method: "goal.show", parameters: { sessionId } },
    {
      method: "goal.clear",
      parameters: { commandId, expectedRevision: "5", sessionId },
    },
  ]);
  assert.equal(
    output.stdout(),
    `${sessionId}\tcleared\trevision 6\treceipt_goal1\tnew\n`,
  );
  assert.equal(node.state.goal, NONE);
  assert.equal(node.state.revision, "6");
});

void test("goal clear --expected-revision skips the read, and --json prints the SDK result", async () => {
  const output = fixture(goalNode({ goal: goalAt("5"), revision: "5" }).answer);
  assert.equal(
    await output.run([
      "--json",
      "goal",
      "clear",
      sessionId,
      "--expected-revision",
      "5",
      ...COMMAND,
    ]),
    0,
  );
  assert.deepEqual(output.methods(), ["goal.clear"]);
  assert.deepEqual(JSON.parse(output.stdout()), {
    ok: true,
    result: {
      command: "goal.clear",
      result: {
        commandId: "command_goal1",
        delivery: "new",
        expectedRevision: "5",
        method: "goal.clear",
        receipt: receiptOf("goal.clear", "command_goal1", "6"),
        revision: "6",
        sessionId,
      },
    },
  });
});

void test("goal clear with a stale --expected-revision exits with the conflict and tells the person to run goal show", async () => {
  const node = goalNode({ goal: goalAt("5"), revision: "5" });
  const output = fixture(node.answer);
  assert.equal(
    await output.run(["goal", "clear", sessionId, "--expected-revision", "4"]),
    75,
  );
  assert.match(output.stderr(), /The goal is at revision 5, not 4\./u);
  assert.match(output.stderr(), new RegExp(`maia goal show ${sessionId}`, "u"));
  assert.equal(node.state.goal?.revision, "5");
});

void test("a goal set again after a clear keeps counting from the record's revision", async () => {
  const node = goalNode({ goal: goalAt("5"), revision: "5" });
  assert.equal(await fixture(node.answer).run(["goal", "clear", sessionId]), 0);
  const again = fixture(node.answer, {
    input: NEXT_TEXT,
    stdinIsTerminal: false,
  });
  assert.equal(await again.run(["goal", "set", sessionId, ...COMMAND]), 0);
  assert.match(again.stdout(), /revision 7\t/u);
});

void test("--expected-revision must be a revision, and every command takes one Session and no stray option", async () => {
  await Promise.all(
    [
      ["goal", "update", sessionId, "--expected-revision", "abc"],
      ["goal", "update", sessionId, "--expected-revision", "0"],
      ["goal", "clear", sessionId, "--expected-revision", "-1"],
      ["goal", "clear", sessionId, "--expected-revision"],
      ["goal", "clear", sessionId, "--revision", "1"],
      ["goal", "show", sessionId, "--file", "x"],
      ["goal", "set", sessionId, "second-session"],
      ["goal", "set"],
      ["goal", "show"],
    ].map(async (argv) => {
      const output = fixture(
        goalNode({ goal: goalAt("1"), revision: "1" }).answer,
        {
          stdinIsTerminal: false,
        },
      );
      assert.equal(await output.run(argv), 64, argv.join(" "));
      assert.deepEqual(output.requests, [], argv.join(" "));
    }),
  );
});

const DOD_GOAL: Goal = {
  ...goalAt("1"),
  dod: [
    { done: NONE, line: 1, text: "Tests pass, lint passes." },
    { done: NONE, line: 2, text: "Docs updated." },
  ],
};

void test("goal set sends each --dod line in order, a comma kept, and --budget-turns as a budget in turns", async () => {
  await withFile(TEXT, async (path) => {
    const output = fixture(goalNode(NO_GOAL).answer);
    assert.equal(
      await output.run([
        "goal",
        "set",
        sessionId,
        "--file",
        path,
        "--dod",
        "Tests pass, lint passes.",
        "--dod=Docs updated.",
        "--budget-turns",
        "40",
        ...COMMAND,
      ]),
      0,
    );
    assert.deepEqual(parameters(output.requests[0]), {
      budget: { limit: 40, unit: "turns" },
      commandId: "command_goal1",
      dod: [{ text: "Tests pass, lint passes." }, { text: "Docs updated." }],
      sessionId,
      text: TEXT,
    });
    const shown = fixture(
      goalNode({
        goal: { ...DOD_GOAL, budget: { limit: 40, unit: "turns", used: 3 } },
        revision: "1",
      }).answer,
    );
    assert.equal(await shown.run(["goal", "show", sessionId]), 0);
    assert.match(
      shown.stdout(),
      /^Revision: 1\nVersion: {2}1\nState: {4}active\nBudget: {3}3\/40 turns\n/u,
    );
    assert.match(
      shown.stdout(),
      /\n1\. \[ \] Tests pass, lint passes\.\n2\. \[ \] Docs updated\.\n$/u,
    );
  });
});

void test("goal mark reads the revision, marks the line with its evidence and prints the new state", async () => {
  const node = goalNode({ goal: DOD_GOAL, revision: "1" });
  const output = fixture(node.answer);
  assert.equal(
    await output.run([
      "goal",
      "mark",
      sessionId,
      "2",
      "--evidence",
      "commit 1a2b3c4",
    ]),
    0,
  );
  assert.deepEqual(output.methods(), ["goal.show", "goal.mark"]);
  const sent = parameters(output.requests[1]);
  assert.deepEqual(
    { ...(sent as object), commandId: "" },
    {
      commandId: "",
      evidence: "commit 1a2b3c4",
      expectedRevision: "1",
      line: 2,
      sessionId,
    },
  );
  assert.match(textField(sent, "commandId"), GENERATED_ID);
  assert.equal(
    output.stdout(),
    `${sessionId}\trevision 2\tactive\t${DIGEST}\treceipt_goal1\tnew\n`,
  );
  assert.deepEqual(node.state.goal?.dod[1]?.done, {
    at,
    by: "actor_local_user",
    evidence: "commit 1a2b3c4",
  });
});

void test("goal transition moves the goal at the named revision, and a stale one points at goal show", async () => {
  const node = goalNode({ goal: DOD_GOAL, revision: "1" });
  const output = fixture(node.answer);
  assert.equal(
    await output.run([
      "goal",
      "transition",
      sessionId,
      "paused",
      "--expected-revision",
      "1",
      ...COMMAND,
    ]),
    0,
  );
  assert.deepEqual(output.requests, [
    {
      method: "goal.transition",
      parameters: {
        commandId: "command_goal1",
        expectedRevision: "1",
        sessionId,
        state: "paused",
      },
    },
  ]);
  assert.match(output.stdout(), /\trevision 2\tpaused\t/u);
  const stale = fixture(node.answer);
  assert.equal(
    await stale.run([
      "goal",
      "transition",
      sessionId,
      "active",
      "--expected-revision",
      "1",
    ]),
    75,
  );
  assert.match(stale.stderr(), /maia goal show/u);
});

void test("goal mark and goal transition refuse a bad line, no evidence, budget or an unknown state before any request", async () => {
  await Promise.all(
    [
      ["goal", "mark", sessionId, "0", "--evidence", "commit 1"],
      ["goal", "mark", sessionId, "one", "--evidence", "commit 1"],
      ["goal", "mark", sessionId, "1"],
      ["goal", "mark", sessionId, "1", "--evidence", ""],
      ["goal", "mark", sessionId, "--evidence", "commit 1"],
      ["goal", "mark", sessionId, "1", "--evidence", "x", "--command-id", "c"],
      ["goal", "transition", sessionId, "budget", "--expected-revision", "1"],
      ["goal", "transition", sessionId, "archived", "--expected-revision", "1"],
      ["goal", "transition", sessionId],
      ["goal", "set", sessionId, "--dod"],
      ["goal", "set", sessionId, "--dod", "--budget-turns", "1"],
      ["goal", "set", sessionId, "--check", "pnpm test", "--dod", "Tests."],
      ["goal", "set", sessionId, "--dod", "T.", "--check", "a", "--check", "b"],
      ["goal", "set", sessionId, "--dod", "Tests.", "--check"],
      ["goal", "show", sessionId, "--history", "0"],
      ["goal", "show", sessionId, "--history", "17"],
      ["goal", "set", sessionId, "--budget-turns", "0"],
      ["goal", "set", sessionId, "--budget-turns", "ten"],
      ["goal", "set", sessionId, "--budget-turns", "10001"],
    ].map(async (argv) => {
      const output = fixture(
        goalNode({ goal: DOD_GOAL, revision: "1" }).answer,
        { stdinIsTerminal: false },
      );
      assert.equal(await output.run(argv), 64, argv.join(" "));
      assert.deepEqual(
        output.methods().filter((method) => method !== "goal.show"),
        [],
        argv.join(" "),
      );
    }),
  );
});

void test("goal set gives each --dod line the --check after it, a comma kept in both", async () => {
  await withFile(TEXT, async (path) => {
    const output = fixture(goalNode(NO_GOAL).answer);
    assert.equal(
      await output.run([
        "goal",
        "set",
        sessionId,
        "--file",
        path,
        "--dod",
        "Tests pass.",
        "--check",
        "pnpm test --filter a,b",
        "--dod=Docs updated.",
        ...COMMAND,
      ]),
      0,
      output.stderr(),
    );
    assert.deepEqual(field(parameters(output.requests[0]), "dod"), [
      { run: "pnpm test --filter a,b", text: "Tests pass." },
      { text: "Docs updated." },
    ]);
  });
});

void test("goal update with --dod alone keeps the text, reads no input and makes the next version", async () => {
  const node = goalNode({ goal: DOD_GOAL, revision: "1" });
  const output = fixture(node.answer);
  assert.equal(
    await output.run([
      "goal",
      "update",
      sessionId,
      "--dod",
      "Tests pass.",
      "--check=pnpm test",
      "--expected-revision",
      "1",
      ...COMMAND,
    ]),
    0,
    output.stderr(),
  );
  assert.deepEqual(output.stdinRequests, []);
  assert.deepEqual(output.requests, [
    {
      method: "goal.update",
      parameters: {
        commandId: "command_goal1",
        dod: [{ run: "pnpm test", text: "Tests pass." }],
        expectedRevision: "1",
        sessionId,
      },
    },
  ]);
  assert.equal(node.state.goal?.version, 2);
  assert.equal(node.state.goal?.text, TEXT);
});

void test("goal show --history asks for that many versions", async () => {
  const output = fixture(goalNode({ goal: DOD_GOAL, revision: "1" }).answer);
  assert.equal(
    await output.run(["goal", "show", sessionId, "--history", "16"]),
    0,
  );
  assert.deepEqual(output.requests, [
    { method: "goal.show", parameters: { history: 16, sessionId } },
  ]);
});

const PROJECT = "project_01";
const LISTED = {
  items: [
    {
      budget: { limit: 8, unit: "turns", used: 3 },
      dod: { done: 1, total: 2 },
      revision: "4",
      sessionId,
      setAt: at,
      state: "active",
      text: "Ship the goal slice.",
      version: 2,
    },
  ],
  method: "goal.list",
  projectId: PROJECT,
} as const;

void test("goal list reads a Project's goals: one row each, and --json carries the SDK result", async () => {
  const output = fixture(() => ({ ok: true, result: LISTED }));
  assert.equal(
    await output.run([
      "goal",
      "list",
      "--project",
      PROJECT,
      "--state",
      "active",
      "--limit",
      "5",
    ]),
    0,
  );
  assert.deepEqual(output.requests, [
    {
      method: "goal.list",
      parameters: { limit: 5, projectId: PROJECT, state: "active" },
    },
  ]);
  assert.match(
    output.stdout(),
    new RegExp(
      `^SESSION +STATE +DONE +BUDGET +GOAL\\n${sessionId} +active +1/2 +3/8 turns +Ship the goal slice\\.\\n$`,
      "u",
    ),
  );
  const json = fixture(() => ({ ok: true, result: LISTED }));
  assert.equal(
    await json.run(["goal", "list", "--project", PROJECT, "--json"]),
    0,
  );
  assert.deepEqual(JSON.parse(json.stdout()), {
    ok: true,
    result: { command: "goal.list", result: LISTED },
  });
});

void test("goal list needs --project, a known state and a limit from 1 to 50 before any request", async () => {
  await Promise.all(
    [
      ["goal", "list"],
      ["goal", "list", "--project", PROJECT, "--state", "asleep"],
      ["goal", "list", "--project", PROJECT, "--limit", "51"],
    ].map(async (argv) => {
      const output = fixture(() => ({ ok: true, result: LISTED }));
      assert.equal(await output.run(argv), 64, argv.join(" "));
      assert.deepEqual(output.requests, []);
    }),
  );
});
