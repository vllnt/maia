import assert from "node:assert/strict";
import test from "node:test";

import { at, AUTH_URL, harness } from "./testing/harness.js";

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
