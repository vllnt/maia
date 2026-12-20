import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { CODE, COMPLETE, expectNoCode, harness } from "./testing/harness.js";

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
