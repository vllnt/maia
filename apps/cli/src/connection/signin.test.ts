import assert from "node:assert/strict";
import test from "node:test";

import type { Connection } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import { replayStdin } from "../command-line/input/index.js";
import type { CliDependencies, CliIo } from "../index.js";
import { makeTestCli } from "../testing/cli.js";
import {
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

const nil = JSON.parse("null") as null;
const at = "2026-12-06T10:00:00.000Z";
const AUTH_URL = "https://auth.example.com/oauth/authorize?code=true";
/** A fake one-time code: the vendor's part, a `#`, then its state. */
const CODE = "fake-code-Zq81#fake-state-Lm42";
const CODE_PARTS = ["fake-code-Zq81", "fake-state-Lm42"];

const account = (revision: string): Connection => ({
  configRoot: { kind: "maia-managed", path: "/private/maia/accounts/c1" },
  connectionId: "connection_c1",
  createdAt: at,
  executor: "claude-code",
  limitedUntil: nil,
  maxConcurrentSessions: 2,
  name: "claude-1",
  revision,
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: at,
});

type Request = {
  readonly method: string;
  readonly parameters: Readonly<Record<string, string>>;
};

/** A write's answer one revision past the one it expected, with its receipt. */
const revised = ({ method, parameters }: Request) => {
  const connection = account(
    String(BigInt(parameters.expectedRevision ?? "0") + 1n),
  );
  return {
    commandId: parameters.commandId,
    connection,
    delivery: "new",
    expectedRevision: parameters.expectedRevision,
    method,
    receipt: {
      actorId: "actor_local_user",
      aggregateRevision: connection.revision,
      commandId: parameters.commandId,
      createdAt: at,
      eventCursor: "1",
      method,
      receiptId: "receipt_01",
      schemaVersion: 1,
      state: "succeeded",
      target: { id: connection.connectionId, type: "connection" },
      updatedAt: at,
    },
  };
};

type Refusal = { readonly code: string; readonly message: string };

type Options = {
  readonly dependencies?: Partial<CliDependencies>;
  readonly executor?: string;
  readonly io?: Partial<CliIo>;
};

/** A Node with one account at revision 1, Claude Code unless named; `refusals` answers the next completions. */
const harness = (
  stdin: string,
  refusals: Refusal[] = [],
  options: Options = {},
) => {
  const requests: Request[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const transport = scriptedTransport((payload) => {
    const request = payload as Request;
    requests.push(request);
    if (request.method === "connection.show")
      return {
        ok: true,
        result: {
          connection: {
            ...account("1"),
            executor: options.executor ?? "claude-code",
          },
          method: "connection.show",
        },
      };
    if (request.method === "connection.login.start")
      return {
        ok: true,
        result: {
          ...revised(request),
          login: { authUrl: AUTH_URL, expiresAt: at, loginId: "login_claude" },
        },
      };
    const refusal = refusals.shift();
    return refusal === undefined
      ? { ok: true, result: revised(request) }
      : { error: { ...refusal, retryable: false }, ok: false };
  });
  const io: CliIo = {
    stderr: (text) => stderr.push(text),
    // The CLI's own replay, so the read keeps its byte and chunk limits.
    stdin: replayStdin(stdin),
    stdout: (text) => stdout.push(text),
    ...options.io,
  };
  const cli = makeTestCli(
    scriptedDependencies(
      scriptedConnector(scriptedConnection(transport)),
      options.dependencies,
    ),
  );
  return {
    output: () => `${stdout.join("")}\n${stderr.join("")}`,
    requests,
    run: (argv: readonly string[]) => cli(argv, "0.0.0", io),
    stderr,
    stdout,
  };
};

const COMPLETE = [
  "connection",
  "login",
  "complete",
  "connection_c1",
  "--login",
  "login_claude",
  "--expected-revision",
  "2",
];

const expectNoCode = (text: string) => {
  CODE_PARTS.forEach((part) => {
    assert.equal(text.includes(part), false, `the output holds ${part}`);
  });
};

void test("login start --pasted-code starts Claude Code's sign-in and names the command that takes its code", async () => {
  const node = harness("");
  assert.equal(
    await node.run([
      "connection",
      "login",
      "start",
      "connection_c1",
      "--pasted-code",
    ]),
    0,
  );
  assert.deepEqual(
    node.requests.map(({ method }) => method),
    ["connection.show", "connection.login.start"],
  );
  assert.equal(node.requests[1]?.parameters.flow, "pasted-code");
  assert.equal(node.requests[1]?.parameters.expectedRevision, "1");
  const printed = node.stdout.join("");
  assert.equal(printed.includes(`Open ${AUTH_URL} before ${at}.`), true);
  assert.match(
    printed,
    /paste the code the page shows at its hidden prompt:\n {2}maia connection login complete connection_c1 --login login_claude --expected-revision 2 --code-stdin\n/u,
  );
  assert.equal(/\becho\b|\bpipe\b/u.test(printed), false);

  const json = harness("");
  assert.equal(
    await json.run([
      "--json",
      "connection",
      "login",
      "start",
      "connection_c1",
      "--pasted-code",
    ]),
    0,
  );
  const result = (
    JSON.parse(json.stdout.join("")) as {
      readonly result: {
        readonly result: {
          readonly connection: {
            readonly configRoot: object;
            readonly revision: string;
          };
          readonly login: Readonly<Record<string, string>>;
        };
      };
    }
  ).result.result;
  assert.deepEqual(result.login, {
    authUrl: AUTH_URL,
    expiresAt: at,
    loginId: "login_claude",
  });
  assert.equal(result.connection.revision, "2");
  assert.deepEqual(result.connection.configRoot, { kind: "maia-managed" });
});

void test("login start without a flag takes a pasted code for Claude Code alone", async () => {
  const START = ["connection", "login", "start", "connection_c1"];
  const claude = harness("");
  assert.equal(await claude.run(START), 0, claude.stderr.join(""));
  assert.equal(claude.requests[1]?.parameters.flow, "pasted-code");
  // Codex keeps a browser sign-in, or a device code where this machine opens no browser; this Node answers with a link alone, so the test reads the request.
  const codex = harness("", [], { executor: "codex-cli" });
  await codex.run(START);
  assert.equal(
    ["browser", "device-code"].includes(
      codex.requests[1]?.parameters.flow ?? "",
    ),
    true,
  );
  // A flag still wins. This Node answers with a link, so the test reads the request.
  const asked = harness("", [], { executor: "codex-cli" });
  await asked.run([...START, "--device-code"]);
  assert.equal(asked.requests[1]?.parameters.flow, "device-code");
});

void test("login start refuses a device code and a pasted code at once", async () => {
  const node = harness("");
  assert.equal(
    await node.run([
      "connection",
      "login",
      "start",
      "connection_c1",
      "--device-code",
      "--pasted-code",
    ]),
    64,
  );
  assert.deepEqual(node.requests, []);
  assert.match(
    node.stderr.join(""),
    /'--device-code' or '--pasted-code', not both/u,
  );
});

void test("login complete sends the code from stdin once and never prints it", async () => {
  const human = harness(`  ${CODE}\n`);
  assert.equal(
    await human.run([...COMPLETE, "--code-stdin"]),
    0,
    human.stderr.join(""),
  );
  assert.equal(human.requests.length, 1);
  const sent = human.requests[0];
  assert.equal(sent?.method, "connection.login.complete");
  assert.deepEqual(sent?.parameters, {
    authorizationCode: CODE,
    commandId: sent?.parameters.commandId,
    connectionId: "connection_c1",
    expectedRevision: "2",
    loginId: "login_claude",
  });
  assert.match(
    human.stdout.join(""),
    /^Signed in: connection_c1 claude-1 claude-code enabled .*revision=3/u,
  );
  assert.match(human.stdout.join(""), /Receipt receipt_01\./u);
  expectNoCode(human.output());

  const json = harness(CODE);
  assert.equal(await json.run(["--json", ...COMPLETE, "--code-stdin"]), 0);
  const printed = JSON.parse(json.stdout.join("")) as {
    readonly result: { readonly command: string };
  };
  assert.equal(printed.result.command, "connection.login.complete");
  expectNoCode(json.output());
});

void test("login complete shows the Node's refusal in its words, never the code", async () => {
  const message =
    "That is not the whole code: copy all of it, including the # in the middle. The sign-in still waits for it.";
  const node = harness("fake-code-Zq81", [
    { code: "configuration_invalid", message },
  ]);
  assert.notEqual(await node.run(["--json", ...COMPLETE, "--code-stdin"]), 0);
  assert.equal(node.requests.length, 1);
  assert.match(node.stderr.join(""), /That is not the whole code/u);
  expectNoCode(node.output());
});

void test("login complete removes the code from a Node's refusal that quotes it", async () => {
  const quoting = `The code ${CODE} was refused; fake-code-Zq81 has expired.`;
  await Promise.all(
    [[], ["--json"]].map(async (mode) => {
      const node = harness(CODE, [
        { code: "configuration_invalid", message: quoting },
      ]);
      assert.notEqual(
        await node.run([...mode, ...COMPLETE, "--code-stdin"]),
        0,
      );
      assert.match(
        node.stderr.join(""),
        /The code \[code\] was refused; \[code\] has expired\./u,
      );
      expectNoCode(node.output());
    }),
  );
});

void test("a short paste leaves the Node's refusal readable, and a code-length part is still removed", async () => {
  const message =
    "That is not the whole code: copy all of it, including the # in the middle. The sign-in still waits for it.";
  await Promise.all(
    ["c#d", "e", "#", "co#de"].map(async (pasted) => {
      const node = harness(pasted, [
        { code: "configuration_invalid", message },
      ]);
      assert.notEqual(await node.run([...COMPLETE, "--code-stdin"]), 0);
      assert.equal(node.stderr.join("").includes(message), true, pasted);
    }),
  );
  const quoting = harness("fake.code+Zq81#ab", [
    {
      code: "configuration_invalid",
      message: "fake.code+Zq81 (a+b) was refused; fakeXcode+Zq81 is another.",
    },
  ]);
  assert.notEqual(await quoting.run([...COMPLETE, "--code-stdin"]), 0);
  assert.match(
    quoting.stderr.join(""),
    /\[code\] \(a\+b\) was refused; fakeXcode\+Zq81 is another\./u,
  );
});

void test("at a terminal the code is asked at a hidden prompt, never read unasked", async () => {
  const questions: { question: string; secret?: boolean }[] = [];
  const unread = () => assert.fail("stdin was read at a terminal");
  const typed = harness("", [], {
    io: {
      interactive: true,
      prompt: (question, options) => {
        questions.push({ question, ...options });
        return Effect.succeed(` ${CODE} `);
      },
      stdin: unread,
      stdinIsTerminal: true,
    },
  });
  assert.equal(await typed.run([...COMPLETE, "--code-stdin"]), 0);
  assert.deepEqual(questions, [
    {
      question: "Code from the sign-in page (input is hidden): ",
      secret: true,
    },
  ]);
  assert.equal(typed.requests[0]?.parameters.authorizationCode, CODE);
  expectNoCode(typed.output());

  // `--no-input` at a terminal: no prompt and no wait, a refusal instead.
  const off = harness("", [], { io: { stdin: unread, stdinIsTerminal: true } });
  assert.equal(await off.run([...COMPLETE, "--code-stdin"]), 64);
  assert.deepEqual(off.requests, []);
  assert.match(off.stderr.join(""), /No hidden prompt is possible here/u);
});

void test("login complete refuses a value that is not a sign-in ID before it reads the code", async () => {
  await Promise.all(
    [CODE, "fake-code-Zq81", "login_x#y"].map(async (value) => {
      const node = harness(CODE, [], {
        io: { stdin: () => assert.fail("stdin was read") },
      });
      const argv = COMPLETE.map((token) =>
        token === "login_claude" ? value : token,
      );
      assert.equal(await node.run([...argv, "--code-stdin"]), 64, value);
      assert.deepEqual(node.requests, []);
      assert.match(
        node.stderr.join(""),
        /'--login' takes the sign-in ID 'login start' printed, which begins with 'login_'\./u,
      );
      expectNoCode(node.output());
      assert.equal(node.output().includes("login_x"), false);
    }),
  );
});

void test("standard input past 8 KiB is refused before the Node, even when the code inside fits", async () => {
  const node = harness(`${CODE}${"\n".repeat(8 * 1024)}`);
  assert.equal(await node.run([...COMPLETE, "--code-stdin"]), 64);
  assert.deepEqual(node.requests, []);
  assert.match(node.stderr.join(""), /on standard input/u);
});

void test("login complete takes the code from stdin alone: an argument, an option or no stdin flag is refused before the Node", async () => {
  const attempts: readonly (readonly string[])[] = [
    [...COMPLETE, CODE, "--code-stdin"],
    [...COMPLETE, "--code", CODE, "--code-stdin"],
    [...COMPLETE, `--code=${CODE}`, "--code-stdin"],
    [...COMPLETE, `--authorization-code=${CODE}`],
    COMPLETE,
  ];
  // Each attempt has a Node of its own, so they run side by side.
  await Promise.all(
    attempts.map(async (argv) => {
      const node = harness(CODE);
      assert.equal(await node.run(["--json", ...argv]), 64, argv.join(" "));
      assert.deepEqual(node.requests, [], argv.join(" "));
      expectNoCode(node.output());
    }),
  );
  const empty = harness(" \n");
  assert.equal(await empty.run([...COMPLETE, "--code-stdin"]), 64);
  assert.deepEqual(empty.requests, []);
  assert.match(empty.stderr.join(""), /on standard input/u);
  const spaced = harness("fake-code Zq81");
  assert.equal(await spaced.run([...COMPLETE, "--code-stdin"]), 64);
  assert.deepEqual(spaced.requests, []);
});

void test("an unknown outcome names the command id, and a retry with it sends the same command", async () => {
  const node = harness(CODE, [
    { code: "outcome_unknown", message: "The Node did not answer in time." },
  ]);
  assert.notEqual(await node.run(["--json", ...COMPLETE, "--code-stdin"]), 0);
  const commandId = node.requests[0]?.parameters.commandId ?? "";
  assert.match(commandId, /^command_/u);
  assert.equal(node.stderr.join("").includes(commandId), true);
  expectNoCode(node.output());
  assert.equal(
    await node.run([...COMPLETE, "--code-stdin", "--command-id", commandId]),
    0,
  );
  assert.equal(node.requests[1]?.parameters.commandId, commandId);
  assert.equal(node.requests[1]?.parameters.authorizationCode, CODE);
});

void test("an unknown outcome tells a person to rerun with the command id and the same code", async () => {
  const node = harness(CODE, [
    { code: "outcome_unknown", message: "The Node did not answer in time." },
  ]);
  assert.equal(await node.run([...COMPLETE, "--code-stdin"]), 76);
  const commandId = node.requests[0]?.parameters.commandId ?? "";
  const printed = node.stderr.join("");
  assert.match(printed, /^maia: The Node did not answer in time\.\n/u);
  assert.equal(
    printed.includes(
      `Run the same command again with '--command-id ${commandId}' and paste the same code; the Node answers with the first result.\n`,
    ),
    true,
    printed,
  );
  assert.equal(
    printed.includes(
      `Outcome unknown. Recover with:\n  maia receipt show ${commandId}\n`,
    ),
    true,
    printed,
  );
  expectNoCode(node.output());
});

void test("an unknown outcome prefers a recovery the client gives", async () => {
  const node = harness(CODE, [], {
    dependencies: {
      completeConnectionLogin: () =>
        Effect.succeed({
          error: {
            code: "outcome_unknown",
            message: `The Node dropped the request for ${CODE}.`,
            retryable: false,
          },
          ok: false,
          recovery: { commandId: "command_from_client", profile: "work" },
        }),
    },
  });
  assert.equal(await node.run([...COMPLETE, "--code-stdin"]), 76);
  const printed = node.stderr.join("");
  assert.match(
    printed,
    /maia --profile work receipt show command_from_client/u,
  );
  assert.match(printed, /'--command-id command_from_client'/u);
  expectNoCode(node.output());
});
