import assert from "node:assert/strict";
import test from "node:test";

import { MaiaClientError } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import { type CliIo, makeCli } from "../index.js";
import {
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

const at = "2026-11-24T10:00:00.000Z";
const EXPIRES_AT = "2026-11-24T10:05:00.000Z";
const NAME = "deploy_key";
const DIGEST = `sha256:${"b".repeat(64)}`;
/** A fake value: a test never holds a real one. */
const FAKE_VALUE = "not-a-real-secret-0000";
const GENERATED_ID = /^command_[0-9a-f]{32}$/u;

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;
const textField = (value: unknown, name: string): string => {
  const found = field(value, name);
  return typeof found === "string" ? found : "";
};

const receiptOf = (commandId: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId,
  createdAt: at,
  eventCursor: "3",
  method: "secret.set.confirm",
  receiptId: "receipt_secret1",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: NAME, type: "secret" },
  updatedAt: at,
});

const preview = {
  actorId: "actor_local_user",
  expectedRevision: "0",
  expiresAt: EXPIRES_AT,
  inputDigest: DIGEST,
  issuedAt: at,
  method: "secret.set.preview",
  name: NAME,
};

/** A Node that previews a name and confirms a set; it answers `refusal` to a preview when given one. */
const secretNode =
  (refusal?: ScriptedAnswer) =>
  (payload: unknown): ScriptedAnswer => {
    const method = textField(payload, "method");
    const parameters = field(payload, "parameters");
    if (method === "secret.set.preview")
      return refusal ?? { ok: true, result: preview };
    const commandId = textField(parameters, "commandId");
    return {
      ok: true,
      result: {
        commandId,
        delivery: "new",
        inputDigest: textField(parameters, "inputDigest"),
        method,
        name: NAME,
        receipt: receiptOf(commandId),
      },
    };
  };

type FixtureOptions = {
  readonly answers?: readonly (string | undefined)[];
  readonly interactive?: boolean;
  readonly piped?: unknown;
  readonly stdinIsTerminal?: boolean;
  readonly value?: string;
};

const fixture = (
  answer: (payload: unknown) => ScriptedAnswer,
  {
    answers = [],
    interactive,
    piped,
    stdinIsTerminal,
    value = `${FAKE_VALUE}\n`,
  }: FixtureOptions = {},
) => {
  const requests: unknown[] = [];
  const stdinRequests: unknown[] = [];
  const questions: { question: string; secret: boolean }[] = [];
  const replies = [...answers];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    ...(interactive === true
      ? {
          interactive,
          prompt: (question, options) => {
            questions.push({ question, secret: options?.secret === true });
            return Effect.succeed(replies.shift());
          },
        }
      : {}),
    stderr: (chunk) => {
      stderr.push(chunk);
    },
    stdin: (request) => {
      stdinRequests.push(request);
      return Effect.succeed(
        request.label === "preview" ? JSON.stringify(piped) : value,
      );
    },
    ...(stdinIsTerminal === undefined ? {} : { stdinIsTerminal }),
    stdout: (chunk) => {
      stdout.push(chunk);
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
    everythingPrinted: () => [...stdout, ...stderr].join(""),
    methods: () => requests.map((payload) => textField(payload, "method")),
    questions,
    requests,
    run: (argv: readonly string[]) => Effect.runPromise(cli(argv, "0.0.0", io)),
    stderr: () => stderr.join(""),
    stdinRequests,
    stdout: () => stdout.join(""),
  };
};

const SET = ["secret", "set", NAME] as const;
const confirmOf = (requests: readonly unknown[]): unknown =>
  field(requests.at(-1), "parameters");

void test("set --dry-run previews the name, reads no value and confirms nothing", async () => {
  const output = fixture(secretNode(), { stdinIsTerminal: false });
  assert.equal(await output.run(["--json", ...SET, "--dry-run"]), 0);
  assert.deepEqual(output.requests, [
    { method: "secret.set.preview", parameters: { name: NAME } },
  ]);
  assert.deepEqual(JSON.parse(output.stdout()), {
    ok: true,
    result: { command: "secret.set.preview", result: preview },
  });
  assert.deepEqual(output.stdinRequests, []);
});

void test("set --yes --value-stdin previews, then confirms with the preview's digest and the piped value", async () => {
  const output = fixture(secretNode(), { stdinIsTerminal: false });
  assert.equal(
    await output.run(["--json", ...SET, "--yes", "--value-stdin"]),
    0,
  );
  assert.deepEqual(output.methods(), [
    "secret.set.preview",
    "secret.set.confirm",
  ]);
  const confirm = confirmOf(output.requests);
  assert.match(textField(confirm, "commandId"), GENERATED_ID);
  assert.deepEqual(confirm, {
    commandId: textField(confirm, "commandId"),
    expectedRevision: "0",
    expiresAt: EXPIRES_AT,
    inputDigest: DIGEST,
    name: NAME,
    secretValue: FAKE_VALUE,
  });
  assert.equal(
    JSON.stringify(output.requests[0]).includes(FAKE_VALUE),
    false,
    "the preview request sends no value",
  );
  const printed = JSON.parse(output.stdout()) as unknown;
  assert.equal(
    field(field(printed, "result"), "command"),
    "secret.set.confirm",
  );
  assert.equal(output.everythingPrinted().includes(FAKE_VALUE), false);
});

const ORIGIN = "https://api.example.com";
const BINDING = {
  header: "x-api-key",
  origin: ORIGIN,
  projectId: "project_one",
  workspaceId: "workspace_one",
} as const;

/** A Node that binds the secret to the origin and header a preview names, in its preview and its receipt. */
const boundNode = (payload: unknown): ScriptedAnswer => {
  const answer = secretNode()(payload);
  if (!answer.ok) return answer;
  const { result } = answer;
  return typeof result === "object" && result !== null
    ? { ok: true, result: { ...result, ...BINDING } }
    : answer;
};

void test("set --origin --header --workspace --project binds the secret in the preview, and the confirmation repeats the binding", async () => {
  const output = fixture(boundNode, { stdinIsTerminal: false });
  assert.equal(
    await output.run([
      ...SET,
      "--origin",
      ORIGIN,
      "--header",
      "x-api-key",
      "--workspace",
      "workspace_one",
      "--project",
      "project_one",
      "--yes",
      "--value-stdin",
    ]),
    0,
  );
  assert.deepEqual(output.requests[0], {
    method: "secret.set.preview",
    parameters: { ...BINDING, name: NAME },
  });
  const confirm = confirmOf(output.requests);
  assert.equal(field(confirm, "origin"), ORIGIN);
  assert.equal(field(confirm, "header"), "x-api-key");
  assert.equal(field(confirm, "workspaceId"), "workspace_one");
  assert.equal(field(confirm, "projectId"), "project_one");
  assert.match(output.stdout(), /set\treceipt_/u);
  assert.equal(output.everythingPrinted().includes(FAKE_VALUE), false);
});

void test("set --yes names the command ID a retry reuses, and prints a line a person reads", async () => {
  const output = fixture(secretNode(), { stdinIsTerminal: false });
  assert.equal(
    await output.run([
      ...SET,
      "--yes",
      "--value-stdin",
      "--command-id",
      "command_secret1",
    ]),
    0,
  );
  assert.deepEqual(
    output.requests.map((payload) =>
      textField(field(payload, "parameters"), "commandId"),
    ),
    ["command_secret1", "command_secret1"],
  );
  assert.equal(output.stdout(), `${NAME}\tset\treceipt_secret1\tnew\n`);
});

void test("set without --command-id previews with no command, so the preview refuses a set name", async () => {
  const output = fixture(secretNode(), { stdinIsTerminal: false });
  assert.equal(await output.run([...SET, "--yes", "--value-stdin"]), 0);
  assert.equal(
    field(field(output.requests[0], "parameters"), "commandId"),
    undefined,
  );
});

void test("set drops one trailing line break from a piped value and keeps the rest, so a key file's lines stay", async () => {
  const crlf = fixture(secretNode(), { value: `${FAKE_VALUE}\r\n` });
  assert.equal(await crlf.run([...SET, "--yes", "--value-stdin"]), 0);
  assert.equal(textField(confirmOf(crlf.requests), "secretValue"), FAKE_VALUE);
  const lines = fixture(secretNode(), {
    value: ` ${FAKE_VALUE}\nsecond line \n\n`,
  });
  assert.equal(await lines.run([...SET, "--yes", "--value-stdin"]), 0);
  assert.equal(
    textField(confirmOf(lines.requests), "secretValue"),
    ` ${FAKE_VALUE}\nsecond line \n`,
  );
});

void test("set at a terminal asks to confirm, then reads the value hidden, and prints nothing of it", async () => {
  const output = fixture(secretNode(), {
    answers: ["y", FAKE_VALUE],
    interactive: true,
  });
  assert.equal(await output.run(SET), 0);
  assert.deepEqual(
    output.questions.map(({ secret }) => secret),
    [false, true],
  );
  assert.match(output.questions[0]?.question ?? "", /\[y\/N\] $/u);
  assert.match(output.questions[1]?.question ?? "", /input is hidden/u);
  assert.equal(output.questions[1]?.question.includes(FAKE_VALUE), false);
  assert.equal(
    textField(confirmOf(output.requests), "secretValue"),
    FAKE_VALUE,
  );
  assert.equal(output.everythingPrinted().includes(FAKE_VALUE), false);
  assert.match(output.stderr(), /hidden and goes to this Node's secret store/u);
});

void test("set at a terminal declines without a value, and sends nothing past the preview", async () => {
  const declined = fixture(secretNode(), {
    answers: ["n"],
    interactive: true,
  });
  assert.equal(await declined.run(SET), 1);
  assert.deepEqual(declined.methods(), ["secret.set.preview"]);
  const empty = fixture(secretNode(), {
    answers: ["y", ""],
    interactive: true,
  });
  assert.equal(await empty.run(SET), 64);
  assert.match(empty.stderr(), /No value was given; nothing changed\./u);
  assert.deepEqual(empty.methods(), ["secret.set.preview"]);
});

void test("set --yes with no value channel names '--value-stdin' and sends nothing past the preview", async () => {
  const output = fixture(secretNode(), { stdinIsTerminal: false });
  assert.equal(await output.run([...SET, "--yes"]), 64);
  assert.match(output.stderr(), /--value-stdin/u);
  assert.deepEqual(output.methods(), ["secret.set.preview"]);
  assert.deepEqual(output.stdinRequests, []);
});

void test("set refuses '--value-stdin' with a preview, a prompt or a piped confirmation, before any request", async () => {
  const dryRun = fixture(secretNode());
  assert.equal(await dryRun.run([...SET, "--dry-run", "--value-stdin"]), 64);
  const prompt = fixture(secretNode(), { interactive: true });
  assert.equal(await prompt.run([...SET, "--value-stdin"]), 64);
  const piped = fixture(secretNode(), { piped: {} });
  assert.equal(
    await piped.run(["secret", "set", "--confirm-stdin", "--value-stdin"]),
    64,
  );
  [dryRun, prompt, piped].forEach((output) => {
    assert.deepEqual(output.requests, []);
    assert.match(output.stderr(), /--value-stdin/u);
  });
});

void test("set takes no option that could carry the value on the command line", async () => {
  const output = fixture(secretNode());
  const code = await output.run([...SET, "--yes", "--value", FAKE_VALUE]);
  assert.equal(code, 64);
  assert.deepEqual(output.requests, []);
  assert.equal(
    output.everythingPrinted().includes(FAKE_VALUE),
    false,
    "an unknown option's value is not echoed",
  );
  const second = fixture(secretNode());
  assert.equal(
    await second.run([...SET, FAKE_VALUE, "--yes", "--value-stdin"]),
    64,
  );
  assert.deepEqual(second.requests, []);
  assert.equal(second.everythingPrinted().includes(FAKE_VALUE), false);
});

void test("set --confirm-stdin confirms a piped preview that carries the value", async () => {
  const output = fixture(secretNode(), {
    piped: { ...preview, secretValue: FAKE_VALUE },
  });
  assert.equal(
    await output.run(["--json", "secret", "set", "--confirm-stdin"]),
    0,
  );
  assert.deepEqual(output.methods(), ["secret.set.confirm"]);
  const confirm = confirmOf(output.requests);
  assert.match(textField(confirm, "commandId"), GENERATED_ID);
  assert.equal(textField(confirm, "secretValue"), FAKE_VALUE);
  assert.equal(output.everythingPrinted().includes(FAKE_VALUE), false);
});

void test("set --confirm-stdin reuses the command a piped preview names, and unwraps a --json envelope", async () => {
  const output = fixture(secretNode(), {
    piped: {
      ok: true,
      result: {
        command: "secret.set.preview",
        result: {
          ...preview,
          commandId: "command_secret2",
          secretValue: FAKE_VALUE,
        },
      },
    },
  });
  assert.equal(await output.run(["secret", "set", "--confirm-stdin"]), 0);
  assert.equal(
    textField(confirmOf(output.requests), "commandId"),
    "command_secret2",
  );
});

void test("set --confirm-stdin refuses a piped preview with no value, a changed field or an extra option, and sends nothing", async () => {
  const { secretValue: _omitted, ...unvalued } = {
    ...preview,
    secretValue: "",
  };
  const cases = [
    unvalued,
    { ...preview, inputDigest: "digest", secretValue: FAKE_VALUE },
    { ...preview, secretValue: `${FAKE_VALUE}\u0007` },
    { ...preview, secretValue: "" },
  ];
  await Promise.all(
    cases.map(async (piped) => {
      const output = fixture(secretNode(), { piped });
      assert.equal(await output.run(["secret", "set", "--confirm-stdin"]), 64);
      assert.deepEqual(output.requests, []);
      assert.equal(output.everythingPrinted().includes(FAKE_VALUE), false);
    }),
  );
  const extra = fixture(secretNode(), {
    piped: { ...preview, secretValue: FAKE_VALUE },
  });
  assert.equal(
    await extra.run([
      "secret",
      "set",
      "--confirm-stdin",
      "--command-id",
      "command_x",
    ]),
    64,
  );
  assert.deepEqual(extra.requests, []);
});

void test("set stops at a refused preview, before it reads the value", async () => {
  const output = fixture(
    secretNode({
      error: {
        code: "secret_already_set",
        message: `A secret named ${NAME} already holds a value on this Node, and this Node does not replace one.`,
        retryable: false,
      },
      ok: false,
    }),
    { stdinIsTerminal: false },
  );
  const code = await output.run([...SET, "--yes", "--value-stdin"]);
  assert.notEqual(code, 0);
  assert.deepEqual(output.methods(), ["secret.set.preview"]);
  assert.deepEqual(output.stdinRequests, []);
  assert.match(output.stderr(), /already holds a value/u);
});

void test("set reports a value the schema refuses without echoing it", async () => {
  const bell = `${FAKE_VALUE}\u0007`;
  const control = fixture(secretNode(), { value: bell });
  assert.notEqual(await control.run([...SET, "--yes", "--value-stdin"]), 0);
  assert.deepEqual(control.methods(), ["secret.set.preview"]);
  assert.equal(control.everythingPrinted().includes(FAKE_VALUE), false);
  const long = fixture(secretNode(), { value: "x".repeat(4096) });
  assert.notEqual(await long.run([...SET, "--yes", "--value-stdin"]), 0);
  assert.equal(long.everythingPrinted().includes("xxxxxxxx"), false);
});

void test("set names the command to reconcile when the confirmation's outcome is unknown, and never the value", async () => {
  const requests: unknown[] = [];
  const stderr: string[] = [];
  const stdout: string[] = [];
  const cli = makeCli(
    scriptedDependencies(
      scriptedConnector(
        scriptedConnection({
          request: (envelope) => {
            requests.push(envelope.payload);
            return textField(envelope.payload, "method") ===
              "secret.set.confirm"
              ? Promise.reject(new MaiaClientError("outcome_unknown", "Lost."))
              : scriptedTransport(() => ({
                  ok: true,
                  result: preview,
                })).request(envelope);
          },
        }),
      ),
      NO_REMOTE_NODES,
    ),
  );
  const io: CliIo = {
    stderr: (chunk) => {
      stderr.push(chunk);
    },
    stdin: () => Effect.succeed(`${FAKE_VALUE}\n`),
    stdinIsTerminal: false,
    stdout: (chunk) => {
      stdout.push(chunk);
    },
  };
  const code = await Effect.runPromise(
    cli(
      [
        "--json",
        ...SET,
        "--yes",
        "--value-stdin",
        "--command-id",
        "command_secret3",
      ],
      "0.0.0",
      io,
    ),
  );
  assert.equal(code, 76);
  assert.deepEqual(stdout, []);
  assert.deepEqual(field(JSON.parse(stderr.join("")), "recovery"), {
    commandId: "command_secret3",
  });
  assert.equal([...stdout, ...stderr].join("").includes(FAKE_VALUE), false);
});
