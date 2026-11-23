import assert from "node:assert/strict";
import test from "node:test";

import { MaiaClientError, type MaiaTransport } from "@maiaos/sdk";
import { Effect } from "effect";

import { type CliDependencies, type CliIo, makeCli } from "../../index.js";
import type { CliNodeResult } from "../../local-node/index.js";
import {
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../../testing/scripted-node.js";

import type { RoutineTriggerResult } from "./format.js";

const at = "2026-10-01T00:00:00.000Z";
const actorId = "actor_local_user";
const routineId = `routine_${"a".repeat(32)}`;
const triggerId = `trigger_${"d".repeat(32)}`;
/** An invented secret of 43 printable characters; no real one. */
const secret = ["fake", "signing", "value", "0".repeat(24)].join("-");
const confirmation = {
  inputDigest: `sha256:${"b".repeat(64)}`,
  proof: "p".repeat(43),
};
const filters = [
  { equals: "opened", path: "action" },
  { equals: 42, path: "pull.number" },
  { equals: "7", path: "label" },
  { equals: false, path: "draft" },
] as const;
const addArguments = [
  "trigger",
  "add",
  routineId,
  "--filter",
  "action=opened",
  "--filter",
  "pull.number=42",
  "--filter",
  'label="7"',
  "--filter",
  "draft=false",
  "--rate-per-minute",
  "12",
  "--command-id",
  "command_trigger",
] as const;
const previewInput = {
  commandId: "command_trigger",
  filters,
  ratePerMinute: 12,
  routineId,
} as const;
const preview = {
  ...previewInput,
  ...confirmation,
  actorId,
  expiresAt: "2026-10-01T00:00:30.000Z",
  issuedAt: at,
  method: "routine.trigger.create.preview",
  triggerId,
} as const;
const confirmed = {
  ...previewInput,
  ...confirmation,
  signingSecret: secret,
} as const;
const trigger = {
  confirmedBy: actorId,
  createdAt: at,
  filters,
  id: triggerId,
  ratePerMinute: 12,
  revision: "1",
  routineId,
  schemaVersion: "maia.routine-trigger/v1",
  state: "active",
  updatedAt: at,
} as const;
const receipt = {
  actorId,
  aggregateRevision: "1",
  commandId: previewInput.commandId,
  createdAt: at,
  eventCursor: "4",
  method: "routine.trigger.create.confirm",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: triggerId, type: "routine_trigger" },
  updatedAt: at,
} as const;
const created = {
  actorId,
  commandId: previewInput.commandId,
  delivery: "new",
  inputDigest: confirmation.inputDigest,
  method: "routine.trigger.create.confirm",
  receipt,
  trigger,
} as const;
const disableInput = {
  commandId: "command_disable",
  expectedRevision: "1",
  triggerId,
} as const;
const disabled = {
  delivery: "new",
  method: "routine.trigger.disable",
  receipt: {
    ...receipt,
    aggregateRevision: "2",
    commandId: disableInput.commandId,
    method: "routine.trigger.disable",
  },
  trigger: { ...trigger, revision: "2", state: "disabled" },
} as const;
const listed = {
  method: "routine.trigger.list",
  triggers: [trigger],
} as const;
const listArguments = ["trigger", "list", "--routine", routineId] as const;
const disableArguments = [
  "trigger",
  "disable",
  triggerId,
  "--expected-revision",
  "1",
  "--command-id",
  disableInput.commandId,
] as const;

/** Standard input is `stdin` as text; with an `answer`, a person at the terminal gives it to each question. */
const capture = (options: { answer?: string; stdin?: string } = {}) => {
  const reads: unknown[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    ...(options.answer === undefined
      ? {}
      : {
          interactive: true,
          prompt: () => Effect.succeed(options.answer),
        }),
    stderr: (text) => {
      stderr.push(text);
    },
    ...(options.stdin === undefined
      ? {}
      : {
          stdin: (request) =>
            Effect.sync(() => {
              reads.push(request);
              return options.stdin ?? "";
            }),
        }),
    stdout: (text) => {
      stdout.push(text);
    },
  };
  return {
    io,
    reads,
    stderr,
    stdout,
    text: () => stdout.join("") + stderr.join(""),
  };
};

/** A Node that answers each trigger operation and records what it received. */
const triggerNode = (confirmAnswer?: CliNodeResult<RoutineTriggerResult>) => {
  const calls: { readonly input: unknown; readonly method: string }[] = [];
  const answer =
    (method: string, result: CliNodeResult<RoutineTriggerResult>) =>
    (input: unknown) =>
      Effect.sync(() => {
        calls.push({ input, method });
        return result;
      });
  const cli = makeCli({
    confirmRoutineTriggerCreate: answer(
      "routine.trigger.create.confirm",
      confirmAnswer ?? { ok: true, value: created },
    ),
    disableRoutineTrigger: answer("routine.trigger.disable", {
      ok: true,
      value: disabled,
    }),
    listRoutineTriggers: answer("routine.trigger.list", {
      ok: true,
      value: listed,
    }),
    previewRoutineTriggerCreate: answer("routine.trigger.create.preview", {
      ok: true,
      value: preview,
    }),
  } as Partial<CliDependencies> as CliDependencies);
  return {
    calls,
    run: (
      argv: readonly string[],
      options?: { answer?: string; stdin?: string },
    ) => {
      const output = capture(options);
      return Effect.runPromise(cli(argv, "0.0.0", output.io)).then((code) => ({
        code,
        output,
      }));
    },
  };
};

const SECRET_STDIN = { stdin: `${secret}\n` } as const;

void test("trigger add --dry-run previews the exact input and reads no secret", async () => {
  const node = triggerNode();
  const { code, output } = await node.run(
    ["--json", "routine", ...addArguments, "--dry-run"],
    { stdin: "never read" },
  );
  assert.equal(code, 0, output.stderr.join(""));
  assert.deepEqual(node.calls, [
    { input: previewInput, method: "routine.trigger.create.preview" },
  ]);
  assert.deepEqual(output.reads, []);
  assert.deepEqual(JSON.parse(output.stdout.join("")), {
    ok: true,
    result: { command: preview.method, result: preview },
  });
});

void test("trigger add --yes --secret-stdin previews, then confirms with the secret from stdin alone", async () => {
  const node = triggerNode();
  const { code, output } = await node.run(
    ["--json", "routine", ...addArguments, "--yes", "--secret-stdin"],
    SECRET_STDIN,
  );
  assert.equal(code, 0, output.stderr.join(""));
  assert.deepEqual(node.calls, [
    { input: previewInput, method: "routine.trigger.create.preview" },
    { input: confirmed, method: "routine.trigger.create.confirm" },
  ]);
  assert.deepEqual(output.reads, [
    { label: "signing secret", maxBytes: 1024, maxChunks: 8 },
  ]);
  assert.deepEqual(JSON.parse(output.stdout.join("")), {
    ok: true,
    result: { command: created.method, result: created },
  });
  assert.equal(output.text().includes(secret), false);
  assert.deepEqual(output.stderr, []);
});

void test("trigger add text names the trigger, its path and settings, and where the secret is kept, never the secret", async () => {
  const node = triggerNode();
  const { code, output } = await node.run(
    ["routine", ...addArguments, "--yes", "--secret-stdin"],
    SECRET_STDIN,
  );
  assert.equal(code, 0, output.stderr.join(""));
  const text = output.stdout.join("");
  assert.ok(text.startsWith(`${triggerId}\t/api/v1/triggers/${triggerId}\t`));
  assert.match(text, /\tactive\t1\treceipt_01\tnew\n/u);
  assert.match(text, /rate\t12 per minute\n/u);
  assert.match(text, /filter\tpull\.number=42\n/u);
  assert.match(text, /filter\tlabel="7"\n/u);
  assert.match(text, /Node secret store/u);
  assert.equal(output.text().includes(secret), false);
  assert.equal(output.text().includes(confirmation.proof), false);
});

void test("trigger add reads a filter's value as a boolean, an integer, quoted text or text, commas included", async () => {
  const node = triggerNode();
  const { code } = await node.run([
    "--json",
    "routine",
    "trigger",
    "add",
    routineId,
    "--filter=kind=issue",
    "--filter",
    "title=a,b",
    "--filter",
    "open=true",
    "--filter",
    "count=-3",
    "--filter",
    "zip=007",
    "--filter",
    'quoted="true"',
    "--command-id",
    "command_trigger",
    "--dry-run",
  ]);
  assert.equal(code, 0);
  assert.deepEqual(node.calls[0]?.input, {
    commandId: "command_trigger",
    filters: [
      { equals: "issue", path: "kind" },
      { equals: "a,b", path: "title" },
      { equals: true, path: "open" },
      { equals: -3, path: "count" },
      { equals: "007", path: "zip" },
      { equals: "true", path: "quoted" },
    ],
    ratePerMinute: 6,
    routineId,
  });
});

void test("trigger add without a filter or a rate sends no filters and the default rate", async () => {
  const node = triggerNode();
  await node.run([
    "--json",
    "routine",
    "trigger",
    "add",
    routineId,
    "--command-id",
    "command_trigger",
    "--dry-run",
  ]);
  assert.deepEqual(node.calls[0]?.input, {
    commandId: "command_trigger",
    filters: [],
    ratePerMinute: 6,
    routineId,
  });
});

const refusals: readonly (readonly [
  string,
  readonly string[],
  { answer?: string; stdin?: string },
])[] = [
  ["--yes without --secret-stdin", [...addArguments, "--yes"], SECRET_STDIN],
  [
    "--secret-stdin with --dry-run",
    [...addArguments, "--dry-run", "--secret-stdin"],
    SECRET_STDIN,
  ],
  [
    "--secret-stdin with --confirm-stdin",
    ["trigger", "add", "--confirm-stdin", "--secret-stdin"],
    SECRET_STDIN,
  ],
  [
    "no flag at a terminal",
    addArguments,
    { answer: "y", stdin: `${secret}\n` },
  ],
  ["two confirmation flags", [...addArguments, "--dry-run", "--yes"], {}],
  [
    "a missing routine",
    ["trigger", "add", "--dry-run"],
    { stdin: `${secret}\n` },
  ],
  [
    "a filter without a value",
    [...addArguments, "--filter", "action", "--dry-run"],
    {},
  ],
  [
    "a rate of zero",
    [...addArguments.slice(0, -4), "--rate-per-minute", "0", "--dry-run"],
    {},
  ],
  [
    "a rate above the cap",
    [...addArguments.slice(0, -4), "--rate-per-minute", "61", "--dry-run"],
    {},
  ],
  [
    "a rate that is no number",
    [...addArguments, "--dry-run"].map((token) =>
      token === "12" ? "x" : token,
    ),
    {},
  ],
  ["an unknown option", [...addArguments, "--dry-run", "--secret", secret], {}],
];
refusals.forEach(([name, tail, options]) => {
  void test(`trigger add refuses ${name} before the Node`, async () => {
    const node = triggerNode();
    const { code, output } = await node.run(
      ["--json", "routine", ...tail],
      options,
    );
    assert.equal(code, 64, output.stderr.join(""));
    assert.deepEqual(node.calls, []);
    assert.deepEqual(output.stdout, []);
    assert.deepEqual(output.reads, []);
    assert.equal(output.text().includes(secret), false);
  });
});

void test("trigger add without a flag and no person names the flags and calls nothing", async () => {
  const node = triggerNode();
  const { code, output } = await node.run(
    ["routine", ...addArguments, "--no-input"],
    SECRET_STDIN,
  );
  assert.equal(code, 64);
  assert.deepEqual(node.calls, []);
  assert.match(output.stderr.join(""), /--dry-run.*--confirm-stdin.*--yes/su);
});

const missingSecrets: readonly (readonly [string, { stdin?: string }])[] = [
  ["an empty standard input", { stdin: "" }],
  ["only a newline", { stdin: "\n" }],
  ["no standard input", {}],
];
missingSecrets.forEach(([name, options]) => {
  void test(`trigger add --yes --secret-stdin with ${name} is refused before any Node call`, async () => {
    const node = triggerNode();
    const { code, output } = await node.run(
      ["--json", "routine", ...addArguments, "--yes", "--secret-stdin"],
      options,
    );
    assert.equal(code, 64, output.stderr.join(""));
    assert.deepEqual(node.calls, []);
    assert.deepEqual(output.stdout, []);
  });
});

const weakSecrets = [
  "short",
  `${"x".repeat(40)} with spaces`,
  "x".repeat(257),
  `${secret}\n\n`,
] as const;
weakSecrets.forEach((weak) => {
  void test(`trigger add --yes refuses a secret of ${String(weak.length)} characters without confirming or echoing it`, async () => {
    const node = triggerNode();
    const { code, output } = await node.run(
      ["--json", "routine", ...addArguments, "--yes", "--secret-stdin"],
      { stdin: weak },
    );
    assert.equal(code, 64, output.stderr.join(""));
    assert.deepEqual(
      node.calls.map(({ method }) => method),
      ["routine.trigger.create.preview"],
    );
    assert.match(output.stderr.join(""), /32 to 256 printable ASCII/u);
    assert.equal(output.text().includes(weak.trim()), false);
    assert.deepEqual(output.stdout, []);
  });
});

void test("trigger add --confirm-stdin confirms the piped preview with its signingSecret", async () => {
  const node = triggerNode();
  const { code, output } = await node.run(
    ["--json", "routine", "trigger", "add", "--confirm-stdin"],
    { stdin: JSON.stringify({ ...preview, signingSecret: secret }) },
  );
  assert.equal(code, 0, output.stderr.join(""));
  assert.deepEqual(node.calls, [
    { input: confirmed, method: "routine.trigger.create.confirm" },
  ]);
  assert.deepEqual(JSON.parse(output.stdout.join("")), {
    ok: true,
    result: { command: created.method, result: created },
  });
  assert.equal(output.text().includes(secret), false);
});

void test("trigger add --confirm-stdin accepts the --json --dry-run envelope with the secret added", async () => {
  const node = triggerNode();
  const envelope = {
    ok: true,
    result: {
      command: preview.method,
      result: { ...preview, signingSecret: secret },
    },
  };
  const { code } = await node.run(
    ["--json", "routine", "trigger", "add", "--confirm-stdin"],
    { stdin: JSON.stringify(envelope) },
  );
  assert.equal(code, 0);
  assert.deepEqual(node.calls[0]?.input, confirmed);
});

const piped: readonly (readonly [string, unknown])[] = [
  ["no signingSecret", preview],
  ["a short signingSecret", { ...preview, signingSecret: "short" }],
  [
    "a signingSecret with a space",
    { ...preview, signingSecret: `${secret} extra` },
  ],
  ["a changed proof", { ...preview, proof: "short", signingSecret: secret }],
  [
    "a malformed routine",
    { ...preview, routineId: "routine_x", signingSecret: secret },
  ],
  [
    "a rate above the cap",
    { ...preview, ratePerMinute: 61, signingSecret: secret },
  ],
  [
    "a filter that is no filter",
    { ...preview, filters: [{ path: "a b" }], signingSecret: secret },
  ],
  [
    "a field the confirmation does not take",
    { ...preview, extra: true, signingSecret: secret },
  ],
];
piped.forEach(([name, value]) => {
  void test(`trigger add --confirm-stdin refuses a piped preview with ${name} before the Node, naming no secret`, async () => {
    const node = triggerNode();
    const { code, output } = await node.run(
      ["--json", "routine", "trigger", "add", "--confirm-stdin"],
      { stdin: JSON.stringify(value) },
    );
    assert.equal(code, 64, output.stderr.join(""));
    assert.deepEqual(node.calls, []);
    assert.deepEqual(output.stdout, []);
    assert.equal(output.text().includes(secret), false);
    assert.equal(output.text().includes(confirmation.proof), false);
  });
});

void test("trigger add never prints a secret the Node's refusal quotes", async () => {
  const quoting = triggerNode({
    error: {
      code: "invalid_argument",
      message: `Weak signing secret ${secret}; use a longer one.`,
      retryable: false,
    },
    ok: false,
  });
  const yes = await quoting.run(
    ["--json", "routine", ...addArguments, "--yes", "--secret-stdin"],
    SECRET_STDIN,
  );
  assert.notEqual(yes.code, 0);
  assert.equal(yes.output.text().includes(secret), false);
  assert.match(yes.output.stderr.join(""), /Weak signing secret \[redacted\]/u);
  const piped = await quoting.run(
    ["routine", "trigger", "add", "--confirm-stdin"],
    { stdin: JSON.stringify({ ...preview, signingSecret: secret }) },
  );
  assert.notEqual(piped.code, 0);
  assert.equal(piped.output.text().includes(secret), false);
});

void test("trigger list sends the routine and prints the SDK result as JSON", async () => {
  const node = triggerNode();
  const { code, output } = await node.run([
    "--json",
    "routine",
    ...listArguments,
  ]);
  assert.equal(code, 0, output.stderr.join(""));
  assert.deepEqual(node.calls, [
    { input: { routineId }, method: "routine.trigger.list" },
  ]);
  assert.deepEqual(JSON.parse(output.stdout.join("")), {
    ok: true,
    result: { command: listed.method, result: listed },
  });
});

void test("trigger list text shows one row per trigger with its path, state, rate and filters", async () => {
  const node = triggerNode();
  const { code, output } = await node.run(["routine", ...listArguments]);
  assert.equal(code, 0, output.stderr.join(""));
  const [header, row] = output.stdout.join("").split("\n");
  assert.match(
    header ?? "",
    /^TRIGGER\s+PATH\s+STATE\s+REVISION\s+RATE\s+FILTERS$/u,
  );
  assert.match(
    row ?? "",
    new RegExp(
      `^${triggerId}\\s+/api/v1/triggers/${triggerId}\\s+active\\s+1\\s+12/min\\s+action="opened",pull\\.number=42,label="7",draft=false$`,
      "u",
    ),
  );
});

void test("trigger list needs exactly one routine", async () => {
  const node = triggerNode();
  const codes = await Promise.all(
    [
      ["trigger", "list"],
      ["trigger", "list", routineId],
      [...listArguments, "extra"],
    ].map(async (tail) => {
      const { code } = await node.run(["--json", "routine", ...tail]);
      return code;
    }),
  );
  assert.deepEqual(codes, [64, 64, 64]);
  assert.deepEqual(node.calls, []);
});

void test("trigger disable sends one revision-guarded call and prints the SDK result as JSON", async () => {
  const node = triggerNode();
  const { code, output } = await node.run([
    "--json",
    "routine",
    ...disableArguments,
  ]);
  assert.equal(code, 0, output.stderr.join(""));
  assert.deepEqual(node.calls, [
    { input: disableInput, method: "routine.trigger.disable" },
  ]);
  assert.deepEqual(JSON.parse(output.stdout.join("")), {
    ok: true,
    result: { command: disabled.method, result: disabled },
  });
});

void test("trigger disable text names the trigger, its state, revision and receipt", async () => {
  const node = triggerNode();
  const { output } = await node.run(["routine", ...disableArguments]);
  assert.equal(
    output.stdout.join(""),
    `${triggerId}\t/api/v1/triggers/${triggerId}\tdisabled\t2\treceipt_01\tnew\n`,
  );
});

const invalidDisable = [
  ["trigger", "disable", triggerId],
  ["trigger", "disable", "--expected-revision", "1"],
  ["trigger", "disable", triggerId, "--expected-revision", "x"],
  ["trigger", "disable", triggerId, "extra", "--expected-revision", "1"],
  ["trigger", "disable", triggerId, "--expected-revision", "1", "--dry-run"],
  ["trigger", "disable", triggerId, "--expected-revision", "1", "--yes"],
] as const;
invalidDisable.forEach((tail) => {
  void test(`trigger rejects disable syntax '${tail.join(" ")}' before the Node`, async () => {
    const node = triggerNode();
    const { code, output } = await node.run(["--json", "routine", ...tail]);
    assert.equal(code, 64);
    assert.deepEqual(node.calls, []);
    assert.equal(
      JSON.parse(output.stderr.join("")).error.code,
      "invalid_argument",
    );
  });
});

/** The production CLI over a scripted Node transport. */
const viaNode = (
  transport: (requests: unknown[]) => MaiaTransport,
  options: { stdin?: string } = {},
) => {
  const requests: unknown[] = [];
  const output = capture(options);
  const cli = makeCli(
    scriptedDependencies(
      scriptedConnector(scriptedConnection(transport(requests))),
      NO_REMOTE_NODES,
    ),
  );
  return {
    output,
    requests,
    run: (argv: readonly string[]) =>
      Effect.runPromise(cli(argv, "0.0.0", output.io)),
  };
};

const results: ReadonlyMap<string, unknown> = new Map<string, unknown>([
  ["routine.trigger.create.confirm", created],
  ["routine.trigger.create.preview", preview],
  ["routine.trigger.disable", disabled],
  ["routine.trigger.list", listed],
]);
const methodOf = (payload: unknown): string =>
  typeof payload === "object" && payload !== null
    ? String(Reflect.get(payload, "method"))
    : "";
/** Every trigger operation answers with its fixed result, or with `override`'s result for its method. */
const answerWith =
  (override?: readonly [method: string, result: unknown]) =>
  (requests: unknown[]): MaiaTransport =>
    scriptedTransport((payload): ScriptedAnswer => {
      const method = methodOf(payload);
      return {
        ok: true,
        result: override?.[0] === method ? override[1] : results.get(method),
      };
    }, requests);

void test("trigger add sends the preview, then the exact confirmation with the secret, over the protocol", async () => {
  const previewing = viaNode(answerWith());
  assert.equal(
    await previewing.run(["--json", "routine", ...addArguments, "--dry-run"]),
    0,
  );
  assert.deepEqual(previewing.requests, [
    { method: "routine.trigger.create.preview", parameters: previewInput },
  ]);
  const confirming = viaNode(answerWith(), SECRET_STDIN);
  assert.equal(
    await confirming.run([
      "--json",
      "routine",
      ...addArguments,
      "--yes",
      "--secret-stdin",
    ]),
    0,
    confirming.output.stderr.join(""),
  );
  assert.deepEqual(confirming.requests, [
    { method: "routine.trigger.create.preview", parameters: previewInput },
    { method: "routine.trigger.create.confirm", parameters: confirmed },
  ]);
  assert.equal(confirming.output.text().includes(secret), false);
});

void test("trigger add refuses a Node answer that changed the filters, without printing the secret", async () => {
  const changed = {
    ...created,
    trigger: { ...trigger, filters: [{ equals: "closed", path: "action" }] },
  };
  const confirming = viaNode(
    answerWith(["routine.trigger.create.confirm", changed]),
    SECRET_STDIN,
  );
  const code = await confirming.run([
    "--json",
    "routine",
    ...addArguments,
    "--yes",
    "--secret-stdin",
  ]);
  assert.equal(code, 76);
  assert.deepEqual(confirming.output.stdout, []);
  assert.equal(confirming.output.text().includes(secret), false);
  assert.match(
    confirming.output.stderr.join(""),
    /"commandId":"command_trigger"/u,
  );
});

void test("an unverified trigger confirmation keeps its exact recovery command ID and never prints the secret", async () => {
  const confirming = viaNode(
    (requests) => ({
      request: (envelope) =>
        methodOf(envelope.payload) === "routine.trigger.create.preview"
          ? answerWith()(requests).request(envelope)
          : Promise.reject(new MaiaClientError("outcome_unknown", "Lost.")),
    }),
    SECRET_STDIN,
  );
  assert.equal(
    await confirming.run([
      "--json",
      "routine",
      ...addArguments,
      "--yes",
      "--secret-stdin",
    ]),
    76,
  );
  const failure = JSON.parse(confirming.output.stderr.join("")) as {
    readonly recovery: unknown;
  };
  assert.deepEqual(failure.recovery, { commandId: previewInput.commandId });
  assert.equal(confirming.output.text().includes(secret), false);
});

void test("trigger list and disable send their exact requests over the protocol", async () => {
  const listing = viaNode(answerWith());
  assert.equal(await listing.run(["--json", "routine", ...listArguments]), 0);
  assert.deepEqual(listing.requests, [
    { method: "routine.trigger.list", parameters: { routineId } },
  ]);
  const disabling = viaNode(answerWith());
  assert.equal(
    await disabling.run(["--json", "routine", ...disableArguments]),
    0,
  );
  assert.deepEqual(disabling.requests, [
    { method: "routine.trigger.disable", parameters: disableInput },
  ]);
});
