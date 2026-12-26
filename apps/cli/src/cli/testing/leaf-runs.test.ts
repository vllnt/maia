import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { exitCodeOf } from "../../command-line/index.js";
import { makeCli } from "../../index.js";
import { assertPinned } from "../../testing/pins.js";
import {
  scriptedConnection,
  scriptedConnector,
  scriptedTransport,
} from "../../testing/scripted-node.js";
import { makeCliDependencies } from "../index.js";

import {
  accept,
  assertOneSuccessLine,
  exampleArguments,
  label,
  NODE_NAME,
  observe,
  type Observed,
  OWN_CONTRACT,
  REGISTRY_LOOKUP,
  REMOTE_LEAVES,
} from "./leaf-runs.js";

/** Leaves whose generated example stops at input or confirmation before the Node: stdin, a person, a file to read, or a cross-field rule. */
const GATED_LEAVES = {
  confirmation: 26,
  file: 2,
  input: 19,
  person: 7,
  stdin: 12,
};

/** An attached Session reaches the Node of its own credential, so these refuse `--node` by design (https://maia-os.vllnt.com/en/docs/reference/cli). */
const ATTACHED_ONLY = REMOTE_LEAVES.filter((leaf) =>
  ["session inbox ack", "session inbox check", "session message send"].includes(
    leaf.path.join(" "),
  ),
);
/** The vendor sign-in runs on the remote host over `ssh -t`, never as a request to a Node, so a transport sees none of it. */
const SIGNS_IN_OVER_SSH = new Set(["login"]);
/** A local Node that has registered no remote Node. */
const NO_NODE_CONNECTOR = scriptedConnector(
  scriptedConnection(
    scriptedTransport(() => ({
      ok: true,
      result: { method: "node.remote.list", nodes: [] },
    })),
  ),
);
const BODY_FROM_STDIN = () => Effect.succeed("body");

const reached = (seen: Observed) => seen.local.length + seen.remote.length > 0;

const LOCAL_RUN = observe(["--json"]);
const NAMED_RUN = observe(["--node", NODE_NAME, "--json"]);
const ACCEPTED_RUN = observe(["--json"], accept);
const ACCEPTED_NAMED_RUN = observe(["--node", NODE_NAME, "--json"], accept);

void test("derives the leaves --node applies to from the command tree, as pinned", (context) => {
  const labels = REMOTE_LEAVES.map(label);
  assert.equal(new Set(labels).size, labels.length);
  assertPinned(context, labels, "testing/pinned/remote-leaves.pin.txt");
});

void test("every Node-backed leaf binds the Node --node names, and the local Node without it", async () => {
  const [named, local] = await Promise.all([NAMED_RUN, LOCAL_RUN]);
  assert.deepEqual(
    named
      .filter(({ observed }) => !observed.bound.includes(NODE_NAME))
      .map(({ leaf }) => label(leaf)),
    [],
  );
  assert.deepEqual(
    local
      .filter(({ observed }) =>
        observed.bound.some((name) => name !== undefined),
      )
      .map(({ leaf }) => label(leaf)),
    [],
  );
});

void test("a pinned leaf that reaches this machine's Node sends the same operations over the remote transport, and only a registry lookup to this machine, under --node", async (context) => {
  const [named, local] = await Promise.all([NAMED_RUN, LOCAL_RUN]);
  const routed = local.filter(
    ({ leaf, observed }) =>
      reached(observed) && !SIGNS_IN_OVER_SSH.has(label(leaf)),
  );
  assertPinned(
    context,
    routed.map(({ leaf }) => label(leaf)),
    "testing/pinned/reaching-leaves.pin.txt",
  );
  assert.deepEqual(
    routed.flatMap(({ leaf, observed }) => {
      const seen = named.find((item) => item.leaf === leaf)?.observed;
      // A leaf may send its reads concurrently, `project propose` among them, so the order each transport saw them in varies; compare the operations, not the order.
      const sameOperations =
        JSON.stringify(seen?.remote.toSorted()) ===
        JSON.stringify(observed.local.toSorted());
      const lookupOnly = seen?.local.every(
        (method) => method === REGISTRY_LOOKUP,
      );
      const untouched = observed.remote.length === 0;
      return sameOperations && lookupOnly === true && untouched
        ? []
        : [label(leaf)];
    }),
    [],
  );
});

void test("the commands of the attached Session refuse --node with their reason", async () => {
  await Promise.all(
    ATTACHED_ONLY.map(async (leaf) => {
      const capture = { stderr: "", stdout: "" };
      const code = await Effect.runPromise(
        makeCli(makeCliDependencies(NO_NODE_CONNECTOR))(
          ["--node", NODE_NAME, "--json", ...exampleArguments(leaf)],
          "0.0.0",
          {
            stderr: (text) => void (capture.stderr += text),
            stdin: BODY_FROM_STDIN,
            stdout: (text) => void (capture.stdout += text),
          },
        ),
      );
      assert.equal(code, 64, `${label(leaf)}: ${capture.stderr}`);
      assert.match(capture.stderr, /cannot run with --node/u, label(leaf));
    }),
  );
});

const jsonErrorLine = (stderr: string) => {
  const lines = stderr.split("\n").filter((line) => line !== "");
  assert.equal(lines.length, 1, stderr);
  return JSON.parse(lines[0] ?? "{}") as {
    error?: { code?: string; message?: string; retryable?: boolean };
    ok?: boolean;
  };
};

void test("under --json every failing leaf prints one error line on stderr and nothing on stdout", async () => {
  const observed = await LOCAL_RUN;
  const checked = observed.filter(({ leaf }) => !OWN_CONTRACT.has(label(leaf)));
  checked.forEach(({ leaf, observed: seen }) => {
    const name = label(leaf);
    if (seen.code === 0) {
      assert.equal(JSON.parse(seen.stdout.trim()).ok, true, name);
      return;
    }
    assert.equal(seen.stdout, "", `${name} wrote stdout`);
    const line = jsonErrorLine(seen.stderr);
    assert.equal(line.ok, false, name);
    assert.equal(typeof line.error?.message, "string", name);
    assert.equal(typeof line.error?.retryable, "boolean", name);
    assert.equal(
      seen.code,
      exitCodeOf({
        code: line.error?.code ?? "",
        message: "",
        retryable: false,
      }),
      name,
    );
  });
});

/** Why a generated example stops before the Node: it reads standard input (or invalid JSON from it), a person confirms, a person must act, or it reads a file the example does not have (`migrate plan`). */
const GATES = [
  ["stdin", /standard input/iu],
  ["confirmation", /No person can confirm|Preview with/u],
  ["person", /Only a person can/u],
  ["file", /must name a readable JSON file/u],
  ["input", /Invalid (?:interaction|presentation) input|input is invalid/u],
] as const;

void test("a leaf that stops before the Node names the input or confirmation it needs", async () => {
  const observed = await LOCAL_RUN;
  const gated = observed.filter(
    ({ leaf, observed: seen }) =>
      !reached(seen) &&
      seen.code !== 0 &&
      !OWN_CONTRACT.has(label(leaf)) &&
      !ATTACHED_ONLY.includes(leaf),
  );
  const gates = gated.map(({ leaf, observed: seen }) => {
    const line = jsonErrorLine(seen.stderr);
    const refused = line.error?.code === "permission_denied";
    assert.equal(seen.code, refused ? 77 : 64, label(leaf));
    assert.equal(
      line.error?.code,
      refused ? "permission_denied" : "invalid_argument",
      label(leaf),
    );
    return [
      label(leaf),
      GATES.find(([, pattern]) => pattern.test(line.error?.message ?? ""))?.[0],
    ] as const;
  });
  assert.deepEqual(
    gates.filter(([, gate]) => gate === undefined).map(([name]) => name),
    [],
  );
  assert.deepEqual(
    {
      confirmation: gates.filter(([, gate]) => gate === "confirmation").length,
      file: gates.filter(([, gate]) => gate === "file").length,
      input: gates.filter(([, gate]) => gate === "input").length,
      person: gates.filter(([, gate]) => gate === "person").length,
      stdin: gates.filter(([, gate]) => gate === "stdin").length,
    },
    GATED_LEAVES,
  );
});

void test("doctor and mcp keep their own contracts under --node", async () => {
  const named = await NAMED_RUN;
  const find = (name: string) =>
    named.find(({ leaf }) => label(leaf) === name)?.observed;
  const doctor = find("doctor");
  const report = JSON.parse(doctor?.stdout.trim() ?? "{}") as {
    ok?: boolean;
    result?: { checks?: { scope?: string }[]; node?: string; ok?: boolean };
  };
  assert.equal(report.ok, report.result?.ok);
  assert.equal(report.result?.node, NODE_NAME);
  assert.equal(doctor?.stderr, "");
  assert.equal(
    report.result?.checks?.every(({ scope }) => scope !== undefined),
    true,
  );
  assert.equal(doctor?.code, report.result?.ok === true ? 0 : 70);
  assert.deepEqual(find("mcp")?.served, [NODE_NAME]);
  assert.equal(find("mcp")?.code, 0);
});

/** The leaves that succeed against `accept`. Plain `login` stays out: without `--node` it lists this machine's accounts, and with it the command asks for a vendor (its own test below). */
const SUCCEEDING_LEAVES = [
  "status",
  "inbox list",
  "session approval list",
  "routine list",
  "trigger list",
  "project list",
  "container list",
  "container index list",
  "webhooks list",
  "connection list",
  "connection grant list",
  "connection pool list",
  "node status",
  "hold list",
  "receipt list",
  "mcp server list",
];

void test("under --json every leaf that succeeds prints one ok:true line on stdout and nothing else, with and without --node", async () => {
  const runs = await Promise.all([ACCEPTED_RUN, ACCEPTED_NAMED_RUN]);
  runs.forEach((observed) => {
    assert.deepEqual(
      observed
        .filter(({ observed: seen }) => seen.code === -1)
        .map(({ leaf }) => label(leaf)),
      [],
      "a leaf timed out",
    );
    const succeeded = observed.filter(
      ({ leaf, observed: seen }) =>
        seen.code === 0 &&
        !OWN_CONTRACT.has(label(leaf)) &&
        label(leaf) !== "login",
    );
    assert.deepEqual(
      succeeded.map(({ leaf }) => label(leaf)),
      SUCCEEDING_LEAVES,
    );
    succeeded.forEach(({ leaf, observed: seen }) => {
      assertOneSuccessLine(seen, label(leaf));
    });
  });
});
