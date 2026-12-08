import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { MaiaClientError, type MaiaTransport } from "@maiaos/sdk";
import { Effect } from "effect";

import { parseUsage, treeNodes } from "../command-tree/index.js";
import { type CliDependencies, type CliIo, makeCli } from "../index.js";
import {
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedCall,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

const at = "2026-10-01T00:00:00.000Z";
const routineId = `routine_${"a".repeat(32)}`;
const agentId = `agent_${"2".repeat(32)}`;
const actorId = "actor_local_user";
const hourly = { everyMinutes: 60, startsAt: at } as const;
const routine = {
  confirmedBy: actorId,
  createdAt: at,
  id: routineId,
  name: "Quarter hour",
  nextFireAt: "2026-10-01T00:15:00.000Z",
  revision: "1",
  schedule: { expression: "*/15 * * * *", timezone: "UTC" },
  schemaVersion: "maia.routine/v1",
  state: "active",
  template: {
    executor: "claude-code",
    projectId: "project_01",
    prompt: "Triage the queue.",
  },
  updatedAt: at,
} as const;
const target = {
  commandId: "command_edit",
  expectedRevision: "1",
  routineId,
} as const;
const confirmation = {
  inputDigest: `sha256:${"b".repeat(64)}`,
  proof: "p".repeat(43),
};
const issued = {
  ...confirmation,
  actorId,
  expiresAt: "2026-10-01T00:02:00.000Z",
  issuedAt: at,
};
const receipt = {
  actorId,
  aggregateRevision: "2",
  commandId: target.commandId,
  createdAt: at,
  eventCursor: "4",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: routineId, type: "routine" },
  updatedAt: at,
} as const;
const TARGET = [
  routineId,
  "--expected-revision",
  "1",
  "--command-id",
  target.commandId,
] as const;

const newPrompt = "List the open reviews.";
const nextFireAt = "2026-10-01T01:00:00.000Z";
const updateInput = { ...target, prompt: newPrompt, schedule: hourly } as const;
const UPDATE = [
  "routine",
  "update",
  ...TARGET,
  "--prompt",
  newPrompt,
  "--schedule",
  JSON.stringify(hourly),
] as const;
const updatePreview = {
  ...updateInput,
  ...issued,
  changes: {
    prompt: { after: newPrompt, before: routine.template.prompt },
    schedule: { after: hourly, before: routine.schedule, nextFireAt },
  },
  method: "routine.update.preview",
  name: routine.name,
} as const;
const updateConfirmation = { ...updateInput, ...confirmation } as const;
const updated = {
  changed: ["prompt", "schedule"],
  delivery: "new",
  method: "routine.update.confirm",
  receipt: { ...receipt, method: "routine.update.confirm" },
  routine: {
    ...routine,
    nextFireAt,
    revision: "2",
    schedule: hourly,
    template: { ...routine.template, prompt: newPrompt },
  },
} as const;
const updatePreviewText = `${routineId}\t${issued.expiresAt}\tQuarter hour\nprompt\tTriage the queue.\tList the open reviews.\nschedule\t*/15 * * * * UTC\tevery 60 min from ${at}\nnext\t${nextFireAt}\n`;
const updatedText = `${routineId}\tactive\t2\treceipt_01\tnew\t${nextFireAt}\nchanged\tprompt,schedule\n`;

const moveInput = { ...target, projectId: "project_02" } as const;
const MOVE = ["routine", "move", ...TARGET, "--project", "project_02"] as const;
const movePreview = {
  ...moveInput,
  ...issued,
  fromProjectId: "project_01",
  method: "routine.move.preview",
  moves: { fires: 3, triggers: 1 },
  name: routine.name,
} as const;
const moveConfirmation = { ...moveInput, ...confirmation } as const;
const moved = {
  delivery: "new",
  fromProjectId: "project_01",
  method: "routine.move.confirm",
  receipt: { ...receipt, method: "routine.move.confirm" },
  routine: {
    ...routine,
    revision: "2",
    template: { ...routine.template, projectId: "project_02" },
  },
} as const;
const movePreviewText = `${routineId}\t${issued.expiresAt}\tQuarter hour\nproject\tproject_01\tproject_02\nmoves\ttriggers=1\tfires=3\n`;
const movedText = `${routineId}\tactive\t2\treceipt_01\tnew\t${routine.nextFireAt}\nproject\tproject_01\tproject_02\n`;

/** Standard input is `input` as JSON; with an `answer`, a person at the terminal gives it to each question. */
const capture = (input?: unknown, answer?: string) => {
  const asked: string[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    ...(answer === undefined
      ? {}
      : {
          interactive: true,
          prompt: (question: string) =>
            Effect.sync(() => {
              asked.push(question);
              return answer;
            }),
        }),
    stderr: (text) => {
      stderr.push(text);
    },
    stdin: (request) =>
      Effect.sync(() => {
        assert.deepEqual(request, {
          label: "preview",
          maxBytes: 65_536,
          maxChunks: 256,
        });
        return JSON.stringify(input);
      }),
    stdout: (text) => {
      stdout.push(text);
    },
  };
  return { asked, io, stderr, stdout };
};

/** A Node that previews and confirms an update and a move, recording what each call received. */
const editingNode = () => {
  const calls: (readonly [string, unknown])[] = [];
  const answer =
    <TValue>(operation: string, value: TValue) =>
    (input: unknown) =>
      Effect.sync(() => {
        calls.push([operation, input]);
        return { ok: true as const, value };
      });
  const cli = makeCli({
    confirmRoutineMove: answer("confirmRoutineMove", moved),
    confirmRoutineUpdate: answer("confirmRoutineUpdate", updated),
    previewRoutineMove: answer("previewRoutineMove", movePreview),
    previewRoutineUpdate: answer("previewRoutineUpdate", updatePreview),
  } as Partial<CliDependencies> as CliDependencies);
  const run = (
    argv: readonly string[],
    output: ReturnType<typeof capture> = capture(),
  ) =>
    Effect.runPromise(cli(argv, "0.0.0", output.io)).then((code) => ({
      code,
      stderr: output.stderr.join(""),
      stdout: output.stdout.join(""),
    }));
  return { calls, run };
};

const EDITS = [
  {
    argv: UPDATE,
    confirmation: updateConfirmation,
    confirmed: updated,
    confirmedText: updatedText,
    confirmOperation: "confirmRoutineUpdate",
    input: updateInput,
    name: "update",
    preview: updatePreview,
    previewOperation: "previewRoutineUpdate",
    previewText: updatePreviewText,
    question: "Update this routine? [y/N] ",
    shown:
      /^Update routine routine_a+ "Quarter hour" at revision 1\. A fire that already started keeps what it started with\.\nprompt\tTriage the queue\.\tList the open reviews\.\nschedule\t.*\nnext\t2026-10-01T01:00:00\.000Z\n/u,
  },
  {
    argv: MOVE,
    confirmation: moveConfirmation,
    confirmed: moved,
    confirmedText: movedText,
    confirmOperation: "confirmRoutineMove",
    input: moveInput,
    name: "move",
    preview: movePreview,
    previewOperation: "previewRoutineMove",
    previewText: movePreviewText,
    question: "Move this routine? [y/N] ",
    shown:
      /^Move routine routine_a+ "Quarter hour" at revision 1 from Project project_01 to Project project_02\. Its webhook triggers \(1\) and recorded fires \(3\) stay attached to it\.\n/u,
  },
] as const;

EDITS.forEach((edit) => {
  void test(`routine ${edit.name} --dry-run sends the preview alone and keeps its JSON whole`, async () => {
    const node = editingNode();
    const ran = await node.run(["--json", ...edit.argv, "--dry-run"]);
    assert.equal(ran.code, 0);
    assert.deepEqual(node.calls, [[edit.previewOperation, edit.input]]);
    assert.deepEqual(JSON.parse(ran.stdout), {
      ok: true,
      result: { command: edit.preview.method, result: edit.preview },
    });
    assert.equal(ran.stderr, "");
  });

  void test(`routine ${edit.name} --dry-run prints what would change and never the proof`, async () => {
    const node = editingNode();
    const ran = await node.run([...edit.argv, "--dry-run"]);
    assert.equal(ran.code, 0);
    assert.equal(ran.stdout, edit.previewText);
    assert.equal(ran.stdout.includes(confirmation.proof), false);
  });

  void test(`routine ${edit.name} --confirm-stdin confirms the --json --dry-run output piped back, without the preview's own fields`, async () => {
    const previewing = editingNode();
    const preview = await previewing.run(["--json", ...edit.argv, "--dry-run"]);
    const confirming = editingNode();
    const ran = await confirming.run(
      ["--json", "routine", edit.name, "--confirm-stdin"],
      capture(JSON.parse(preview.stdout)),
    );
    assert.equal(ran.code, 0);
    assert.deepEqual(confirming.calls, [
      [edit.confirmOperation, edit.confirmation],
    ]);
    assert.deepEqual(JSON.parse(ran.stdout), {
      ok: true,
      result: { command: edit.confirmed.method, result: edit.confirmed },
    });
  });

  void test(`routine ${edit.name} --yes previews, then confirms with the digest that preview returned`, async () => {
    const node = editingNode();
    const ran = await node.run([...edit.argv, "--yes"]);
    assert.equal(ran.code, 0);
    assert.deepEqual(node.calls, [
      [edit.previewOperation, edit.input],
      [edit.confirmOperation, edit.confirmation],
    ]);
    assert.equal(ran.stdout, edit.confirmedText);
  });

  void test(`routine ${edit.name} shows a person the change, then confirms what they read`, async () => {
    const node = editingNode();
    const output = capture(undefined, "y");
    const ran = await node.run(edit.argv, output);
    assert.equal(ran.code, 0);
    assert.deepEqual(node.calls, [
      [edit.previewOperation, edit.input],
      [edit.confirmOperation, edit.confirmation],
    ]);
    assert.deepEqual(output.asked, [edit.question]);
    assert.match(ran.stderr, edit.shown);
    assert.equal(ran.stderr.includes(confirmation.proof), false);
  });

  void test(`a person who declines the ${edit.name} changes nothing`, async () => {
    const node = editingNode();
    const ran = await node.run(edit.argv, capture(undefined, "n"));
    assert.equal(ran.code, 1);
    assert.deepEqual(node.calls, [[edit.previewOperation, edit.input]]);
    assert.match(ran.stderr, /Cancelled; nothing changed\./u);
  });

  void test(`routine ${edit.name} without a flag or a person previews nothing and names the flags`, async () => {
    const node = editingNode();
    const ran = await node.run(edit.argv);
    assert.equal(ran.code, 64);
    assert.deepEqual(node.calls, []);
    assert.match(ran.stderr, /--dry-run.*--confirm-stdin/u);
  });

  [
    { ...edit.preview, proof: "short" },
    { ...edit.preview, routineId: "routine_x" },
    { ...edit.input },
    { ...edit.preview, extra: true },
  ].forEach((piped, index) => {
    void test(`routine ${edit.name} refuses inexact piped preview ${String(index)} before the Node`, async () => {
      const node = editingNode();
      const ran = await node.run(
        ["--json", "routine", edit.name, "--confirm-stdin"],
        capture(piped),
      );
      assert.equal(ran.code, 64);
      assert.deepEqual(node.calls, []);
      assert.equal(ran.stderr.includes(confirmation.proof), false);
    });
  });
});

void test("routine update names only the fields its options give, an Agent among them", async () => {
  const node = editingNode();
  const ran = await node.run([
    "--json",
    "routine",
    "update",
    ...TARGET,
    "--agent",
    agentId,
    "--dry-run",
  ]);
  assert.equal(ran.code, 0);
  assert.deepEqual(node.calls, [
    ["previewRoutineUpdate", { ...target, agentId }],
  ]);
});

void test("routine update names a new target Session with --session", async () => {
  const node = editingNode();
  const ran = await node.run([
    "--json",
    "routine",
    "update",
    ...TARGET,
    "--session",
    "session_next",
    "--dry-run",
  ]);
  assert.equal(ran.code, 0);
  assert.deepEqual(node.calls, [
    ["previewRoutineUpdate", { ...target, sessionId: "session_next" }],
  ]);
});

void test("routine update prints an Agent change before the others, and '-' for a schedule that arms no fire", async () => {
  const before = `agent_${"1".repeat(32)}`;
  const event = { event: "session.completed" } as const;
  const preview = {
    ...target,
    ...issued,
    agentId,
    changes: {
      agentId: { after: agentId, before },
      schedule: { after: event, before: hourly },
    },
    method: "routine.update.preview",
    name: routine.name,
    schedule: event,
  } as const;
  const cli = makeCli({
    confirmRoutineUpdate: () => Effect.die(new Error("Not confirmed here.")),
    previewRoutineUpdate: () => Effect.succeed({ ok: true, value: preview }),
  } as Partial<CliDependencies> as CliDependencies);
  const output = capture();
  assert.equal(
    await Effect.runPromise(
      cli(
        [
          "routine",
          "update",
          ...TARGET,
          "--agent",
          agentId,
          "--schedule",
          JSON.stringify(event),
          "--dry-run",
        ],
        "0.0.0",
        output.io,
      ),
    ),
    0,
  );
  assert.equal(
    output.stdout.join(""),
    `${routineId}\t${issued.expiresAt}\tQuarter hour\nagent\t${before}\t${agentId}\nschedule\tevery 60 min from ${at}\ton event session.completed\nnext\t-\n`,
  );
});

const withPromptFile = async (
  content: string | Uint8Array,
  use: (path: string) => Promise<void>,
): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), "maia-routine-update-"));
  try {
    const path = join(directory, "prompt.md");
    await writeFile(path, content);
    await use(path);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
};

void test("routine update reads the prompt from --prompt-file exactly as written", async () => {
  const text = "List the open reviews.\n\n\tOldest first.\n";
  await withPromptFile(text, async (path) => {
    const node = editingNode();
    const ran = await node.run([
      "--json",
      "routine",
      "update",
      ...TARGET,
      "--prompt-file",
      path,
      "--dry-run",
    ]);
    assert.equal(ran.code, 0);
    assert.deepEqual(node.calls, [
      ["previewRoutineUpdate", { ...target, prompt: text }],
    ]);
  });
});

void test("a --prompt-file that is missing, a directory or not UTF-8 is a usage error that names the option and no path", async () => {
  await withPromptFile(new Uint8Array([255, 254]), async (binary) => {
    const runs = await Promise.all(
      [`${binary}.absent`, tmpdir(), binary].map(async (path) => {
        const node = editingNode();
        const ran = await node.run([
          "routine",
          "update",
          ...TARGET,
          "--prompt-file",
          path,
          "--dry-run",
        ]);
        assert.deepEqual(node.calls, []);
        assert.equal(ran.stderr.includes(path), false);
        return [ran.code, ran.stderr.split("\n")[0]];
      }),
    );
    assert.deepEqual(runs, [
      [64, "maia: Option '--prompt-file' must name a readable file."],
      [64, "maia: Option '--prompt-file' must name a readable file."],
      [64, "maia: Option '--prompt-file' must name a UTF-8 file."],
    ]);
  });
});

const invalid = [
  [["update", ...TARGET, "--dry-run"], /Name what to change/u],
  [
    ["update", ...TARGET, "--prompt", "a", "--prompt-file", "b", "--dry-run"],
    /Use one of '--prompt' or '--prompt-file'/u,
  ],
  [
    ["update", ...TARGET, "--schedule", "{hourly", "--dry-run"],
    /Option '--schedule' takes the schedule as JSON: a schedule is one of \{"expression": /u,
  ],
  [
    ["update", ...TARGET, "--schedule", '{"everyMinutes":60}', "--dry-run"],
    /The update is invalid: check '--schedule'; a schedule is one of .*\{"everyMinutes": 90, "startsAt": /u,
  ],
  [
    ["update", ...TARGET, "--agent", "agent_01", "--prompt", "Go.", "--yes"],
    /The update is invalid: check '--agent', '--prompt'\./u,
  ],
  [
    ["update", routineId, "--command-id", "c_1", "--prompt", "Go.", "--yes"],
    /'--command-id' needs '--expected-revision'/u,
  ],
  [
    ["update", routineId, "extra", "--expected-revision", "1", "--dry-run"],
    /positional/u,
  ],
  [
    ["update", ...TARGET, "--prompt", "Go.", "--dry-run", "--yes"],
    /Use one of/u,
  ],
  [["update", routineId, "--confirm-stdin"], /no positional/u],
  [
    ["update", ...TARGET, "--project", "project_02", "--dry-run"],
    /unknown option/u,
  ],
  [["move", ...TARGET, "--dry-run"], /Option '--project' is required\./u],
  [
    ["move", routineId, "--command-id", "c_1", "--project", "p_02", "--yes"],
    /'--command-id' needs '--expected-revision'/u,
  ],
  [
    ["move", "--project", "project_02", "--expected-revision", "1", "--yes"],
    /positional/u,
  ],
  [
    ["move", ...TARGET, "--project", "project_02", "--prompt", "Go."],
    /unknown option/u,
  ],
  [["move", routineId, "--confirm-stdin"], /no positional/u],
] as const;
invalid.forEach(([action, message]) => {
  void test(`routine rejects '${action.join(" ")}' before the Node`, async () => {
    const node = editingNode();
    const ran = await node.run(
      ["--json", "routine", ...action],
      capture(updatePreview),
    );
    assert.equal(ran.code, 64);
    assert.deepEqual(node.calls, []);
    assert.equal(ran.stdout, "");
    const failure = JSON.parse(ran.stderr) as {
      readonly error: { readonly code: string; readonly message: string };
    };
    assert.equal(failure.error.code, "invalid_argument");
    assert.match(failure.error.message, message);
  });
});

/** The production CLI over a scripted Node transport; standard input is `input` as JSON. */
const viaNode = (
  transport: (requests: unknown[]) => MaiaTransport,
  input?: unknown,
  overrides: Partial<CliDependencies> = NO_REMOTE_NODES,
) => {
  const requests: unknown[] = [];
  const output = capture(input);
  const cli = makeCli(
    scriptedDependencies(
      scriptedConnector(scriptedConnection(transport(requests))),
      overrides,
    ),
  );
  return {
    output,
    requests,
    run: (argv: readonly string[]) =>
      Effect.runPromise(cli(argv, "0.0.0", output.io)),
  };
};

void test("routine move without --project, in a folder no Project holds, names the option and previews nothing", async () => {
  const node = viaNode((requests) =>
    scriptedTransport(() => ({ ok: true, result: movePreview }), requests),
  );
  assert.equal(
    await node.run(["--json", "routine", "move", ...TARGET, "--dry-run"]),
    64,
  );
  assert.deepEqual(node.requests, []);
  assert.match(
    node.output.stderr.join(""),
    /Pass --project: No registered Project contains this folder/u,
  );
});

void test("routine move without --project, in a folder a Project holds, moves the routine to that Project and says so", async () => {
  const node = viaNode(
    (requests) =>
      scriptedTransport(() => ({ ok: true, result: movePreview }), requests),
    undefined,
    {
      ...NO_REMOTE_NODES,
      call: scriptedCall(() => ({
        ok: true,
        result: {
          id: moveInput.projectId,
          kind: "project",
          match: "path",
          method: "reference.resolve",
          outcome: "resolved",
        },
      })),
    },
  );
  assert.equal(await node.run(["routine", "move", ...TARGET, "--dry-run"]), 0);
  assert.deepEqual(node.requests, [
    { method: "routine.move.preview", parameters: moveInput },
  ]);
  assert.equal(
    node.output.stderr.join(""),
    "--project: project_02 from the current folder\n",
  );
});

EDITS.forEach((edit) => {
  void test(`routine ${edit.name} sends the preview, then the exact confirmation, over the protocol`, async () => {
    const node = viaNode((requests) =>
      scriptedTransport(
        () => ({
          ok: true,
          result: requests.length === 1 ? edit.preview : edit.confirmed,
        }),
        requests,
      ),
    );
    assert.equal(await node.run(["--json", ...edit.argv, "--yes"]), 0);
    assert.deepEqual(node.requests, [
      { method: edit.preview.method, parameters: edit.input },
      { method: edit.confirmed.method, parameters: edit.confirmation },
    ]);
    assert.deepEqual(JSON.parse(node.output.stdout.join("")), {
      ok: true,
      result: { command: edit.confirmed.method, result: edit.confirmed },
    });
  });

  (
    [
      ["storage_conflict", false, 70],
      ["routine_busy", true, 75],
      ["configuration_invalid", false, 70],
      ["resource_not_found", false, 66],
      ["routine_limit_reached", false, 70],
      ["role_denied", false, 77],
    ] as const
  ).forEach(([code, retryable, exit]) => {
    void test(`a ${edit.name} the Node refuses with ${code} exits ${String(exit)}, names the code and confirms nothing`, async () => {
      const node = viaNode((requests) =>
        scriptedTransport(
          () => ({
            error: { code, message: "Refused.", retryable },
            ok: false,
          }),
          requests,
        ),
      );
      assert.equal(await node.run(["--json", ...edit.argv, "--yes"]), exit);
      assert.deepEqual(node.requests, [
        { method: edit.preview.method, parameters: edit.input },
      ]);
      assert.deepEqual(node.output.stdout, []);
      const failure = JSON.parse(node.output.stderr.join("")) as {
        readonly error: { readonly code: string; readonly retryable: boolean };
      };
      assert.deepEqual(
        [failure.error.code, failure.error.retryable],
        [code, retryable],
      );
    });
  });

  void test(`a ${edit.name} confirmation refused at a moved revision exits 70 and names the conflict`, async () => {
    const node = viaNode(
      (requests) =>
        scriptedTransport(
          () => ({
            error: {
              code: "storage_conflict",
              message: "The routine cannot change at that revision.",
              retryable: false,
            },
            ok: false,
          }),
          requests,
        ),
      edit.preview,
    );
    assert.equal(
      await node.run(["--json", "routine", edit.name, "--confirm-stdin"]),
      70,
    );
    assert.deepEqual(node.requests, [
      { method: edit.confirmed.method, parameters: edit.confirmation },
    ]);
    assert.equal(
      (
        JSON.parse(node.output.stderr.join("")) as {
          readonly error: { readonly code: string };
        }
      ).error.code,
      "storage_conflict",
    );
  });

  void test(`an unverified ${edit.name} confirmation keeps its exact recovery command ID`, async () => {
    const node = viaNode(
      (requests) => ({
        request: (envelope) => {
          requests.push(envelope.payload);
          return Promise.reject(
            new MaiaClientError("outcome_unknown", "Lost."),
          );
        },
      }),
      edit.preview,
    );
    assert.equal(
      await node.run(["--json", "routine", edit.name, "--confirm-stdin"]),
      76,
    );
    const stderr = node.output.stderr.join("");
    assert.deepEqual(
      (JSON.parse(stderr) as { readonly recovery: unknown }).recovery,
      { commandId: target.commandId },
    );
    assert.equal(stderr.includes(confirmation.proof), false);
  });
});

const CONFLICT = "The routine cannot change at that revision.";
const conflict = (): ScriptedAnswer => ({
  error: { code: "storage_conflict", message: CONFLICT, retryable: false },
  ok: false,
});

type Sent = {
  readonly method: string;
  readonly parameters: {
    readonly commandId: string;
    readonly expectedRevision?: string;
  };
};

/**
 * A Node whose routine reads at each of `revisions` in turn, the last one from
 * then on, and that answers every other request with `answer`.
 */
const readingNode = (
  revisions: readonly string[],
  answer: (request: Sent) => ScriptedAnswer = conflict,
) => {
  let reads = 0;
  return viaNode((requests) =>
    scriptedTransport((payload) => {
      const request = payload as Sent;
      if (request.method !== "routine.show") return answer(request);
      reads += 1;
      const revision = revisions[Math.min(reads, revisions.length) - 1] ?? "";
      return {
        ok: true,
        result: {
          fires: [],
          method: "routine.show",
          routine: { ...routine, revision },
        },
      };
    }, requests),
  );
};

/** Each request as its method and the revision it names. */
const sent = (requests: readonly unknown[]) =>
  requests.map((request) => {
    const { method, parameters } = request as Sent;
    return [method, parameters.expectedRevision];
  });

const messageOf = (node: ReturnType<typeof viaNode>) =>
  (
    JSON.parse(node.output.stderr.join("")) as {
      readonly error: { readonly message: string };
    }
  ).error.message;

const SHOW = ["routine.show", undefined];
const AGAIN = "Run the command again.";
const READS_ITS_REVISION = [
  {
    argv: ["pause", routineId],
    hint: `Run 'maia routine pause ${routineId}' again.`,
    method: "routine.pause",
  },
  {
    argv: ["resume", routineId],
    hint: `Run 'maia routine resume ${routineId}' again.`,
    method: "routine.resume",
  },
  {
    argv: ["run", routineId, "--dry-run"],
    hint: AGAIN,
    method: "routine.run.preview",
  },
  {
    argv: ["disable", routineId, "--yes"],
    hint: AGAIN,
    method: "routine.disable.preview",
  },
  {
    argv: ["update", routineId, "--prompt", newPrompt, "--yes"],
    hint: AGAIN,
    method: "routine.update.preview",
  },
  {
    argv: ["move", routineId, "--project", "project_02", "--dry-run"],
    hint: AGAIN,
    method: "routine.move.preview",
  },
] as const;

READS_ITS_REVISION.forEach(({ argv, hint, method }) => {
  const [verb] = argv;
  const bare = ["--json", "routine", ...argv];

  void test(`routine ${verb} with no revision named reads the routine, and a revision that moved meanwhile says to run it again`, async () => {
    const node = readingNode(["3", "4"]);
    assert.equal(await node.run(bare), 70);
    assert.deepEqual(sent(node.requests), [SHOW, [method, "3"], SHOW]);
    assert.equal(
      messageOf(node),
      `The revision changed after this command read it (3, now 4). ${hint}`,
    );
  });

  void test(`routine ${verb} with no revision named keeps the Node's message when the revision did not move`, async () => {
    const node = readingNode(["3"]);
    assert.equal(await node.run(bare), 70);
    assert.deepEqual(sent(node.requests), [SHOW, [method, "3"], SHOW]);
    assert.equal(messageOf(node), CONFLICT);
  });

  void test(`routine ${verb} at a named revision reads nothing and keeps the Node's message`, async () => {
    const node = readingNode(["2"]);
    assert.equal(await node.run([...bare, "--expected-revision", "1"]), 70);
    assert.deepEqual(sent(node.requests), [[method, "1"]]);
    assert.equal(messageOf(node), CONFLICT);
  });

  void test(`routine ${verb} with --command-id and no revision is refused before the Node`, async () => {
    const node = readingNode(["1"]);
    assert.equal(await node.run([...bare, "--command-id", "command_edit"]), 64);
    assert.deepEqual(node.requests, []);
    assert.match(
      messageOf(node),
      /'--command-id' needs '--expected-revision'/u,
    );
  });
});

void test("every routine leaf whose revision is optional proves above that it sends the revision it read, never the stand-in", () => {
  const optional = treeNodes()
    .filter(
      ({ forms, path }) =>
        path[0] === "routine" &&
        forms.some(({ usage }) =>
          parseUsage(usage).args.some(
            ({ name, required }) => name === "--expected-revision" && !required,
          ),
        ),
    )
    .map(({ path }) => path.slice(1).join(" "));
  assert.deepEqual(
    optional.toSorted(),
    READS_ITS_REVISION.map(({ argv }) => argv[0]).toSorted(),
  );
});

EDITS.forEach((edit) => {
  void test(`routine ${edit.name} with no revision named reads it, previews at it and confirms that preview`, async () => {
    const { argv, confirmation, confirmed, input, preview } = edit;
    const node = readingNode(["3"], ({ method, parameters }) => ({
      ok: true,
      result:
        method === preview.method
          ? { ...preview, ...parameters }
          : {
              ...confirmed,
              receipt: {
                ...confirmed.receipt,
                commandId: parameters.commandId,
              },
            },
    }));
    const bare = [...argv.slice(0, 3), ...argv.slice(TARGET.length + 2)];
    assert.equal(await node.run(["--json", ...bare, "--yes"]), 0);
    const [, { parameters }] = node.requests as [unknown, Sent];
    const read = { commandId: parameters.commandId, expectedRevision: "3" };
    assert.match(read.commandId, /^command_/u);
    assert.deepEqual(node.requests, [
      { method: "routine.show", parameters: { routineId } },
      { method: preview.method, parameters: { ...input, ...read } },
      { method: confirmed.method, parameters: { ...confirmation, ...read } },
    ]);
  });
});
