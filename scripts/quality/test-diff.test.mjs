import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";
import { runCommand } from "../lib/process.mjs";

import {
  canonicalJson,
  caseChecks,
  caseFailure,
  checkVectors,
  cliOutput,
  connectionFile,
  coveredOperations,
  detailOf,
  firstDifference,
  HOST_ABI_OPCODES,
  httpOutput,
  ignorePaths,
  MINIMUM_OPERATIONS,
  missingOpcodes,
  NATIVE_UNAVAILABLE,
  normalize,
  probeResults,
  startAfter,
  startNode,
  startRecorder,
  substitute,
  targetFor,
  varyPaths,
} from "./test-diff.mjs";

/**
 * @template TValue
 * @param {string} path @returns {TValue}
 */
const fixture = (path) => {
  /** @type {unknown} */
  const value = JSON.parse(
    readFileSync(
      join(repositoryRoot, "scripts/quality/fixtures", path),
      "utf8",
    ),
  );
  return /** @type {TValue} */ (value);
};

/** @typedef {import("./test-diff.mjs").Vector} Vector */
/** @param {unknown} value @param {string} key @returns {unknown} */
const at = (value, key) =>
  key
    .split(".")
    .reduce(
      (/** @type {unknown} */ node, part) =>
        typeof node === "object" && node !== null
          ? /** @type {Record<string, unknown>} */ (node)[part]
          : undefined,
      value,
    );
/** @typedef {import("./test-diff.mjs").OperationCase} OperationCase */

const hex = (/** @type {string} */ character) => character.repeat(32);
const context = () => ({ ids: new Map(), root: "/run/root" });
const digest = `${hex("c")}${hex("c")}`;
/** @param {unknown} raw @param {ReadonlyMap<string, string>} [values] */
const varyContext = (raw, values = new Map()) => ({
  ids: new Map(),
  raw,
  values,
  windows: [
    {
      end: Date.parse("2026-12-11T12:00:01.000Z"),
      id: "session-create",
      start: Date.parse("2026-12-11T12:00:00.000Z"),
    },
  ],
});

void test("canonical JSON sorts keys at every depth and keeps array order", () => {
  assert.equal(
    canonicalJson(JSON.parse('{"b":[{"d":1,"c":2},3],"a":{"f":1,"e":2}}')),
    '{"a":{"e":2,"f":1},"b":[{"c":2,"d":1},3]}',
  );
});

void test("normalize numbers generated IDs by first appearance in sorted key order", () => {
  const session = `session_${hex("a")}`;
  const project = `project_${hex("b")}`;
  const input = JSON.parse(
    `{"b":{"id":"${session}","text":"Session ${session} has no executor"},"a":"${project}"}`,
  );
  assert.deepEqual(normalize(input, context()), {
    a: "project_<1>",
    b: { id: "session_<2>", text: "Session session_<2> has no executor" },
  });
});

void test("normalize changes generated IDs and the run folder, never a digest, time, token or cursor", () => {
  const exact = {
    catalogDigest: `sha256:${digest}`,
    cursor: "ev1.eyJzZXEiOiIxIn0abc",
    proof: `${"a1".repeat(21)}b`,
    time: "2026-12-11T12:00:00.500Z",
  };
  assert.deepEqual(normalize(exact, context()), exact);
  assert.equal(
    normalize("/run/root/repository", context()),
    "<root>/repository",
  );
});

void test("an ID keeps its prefix, digits included, at any length", () => {
  assert.equal(
    normalize(`port_lease_${hex("d")}`, context()),
    "port_lease_<1>",
  );
  assert.equal(
    normalize(`v2_session_${hex("a")}`, context()),
    "v2_session_<1>",
  );
});

void test("a varying digest keeps its format, and a value of another format stays", () => {
  const raw = {
    bare: digest,
    other: "sha256:short",
    prefixed: `sha256:${digest.replace("c", "d")}`,
  };
  const vary = { bare: "digest", other: "digest", prefixed: "digest" };
  assert.deepEqual(varyPaths(raw, vary, varyContext(raw)), {
    bare: "<hex64:1>",
    other: "sha256:short",
    prefixed: "sha256:<digest:2>",
  });
});

void test("a varying time names the case it falls in and keeps its precision", () => {
  const raw = {
    early: "2026-12-11T11:59:59.999Z",
    milliseconds: "2026-12-11T12:00:00.500Z",
    nanoseconds: "2026-12-11T12:00:00.500000000Z",
    seconds: "2026-12-11T12:00:01Z",
    tomorrow: "2026-12-12T12:00:00.500Z",
  };
  const vary = Object.fromEntries(Object.keys(raw).map((key) => [key, "time"]));
  assert.deepEqual(varyPaths(raw, vary, varyContext(raw)), {
    early: "2026-12-11T11:59:59.999Z",
    milliseconds: "<time:ms@session-create>",
    nanoseconds: "<time:ns@session-create>",
    seconds: "<time:s@session-create>",
    tomorrow: "2026-12-12T12:00:00.500Z",
  });
});

void test("a time two case windows hold stays raw, so the comparison fails", () => {
  const time = Date.parse("2026-12-11T12:00:00.500Z");
  const raw = { ts: "2026-12-11T12:00:00.500Z" };
  const windows = [
    { end: time, id: "task-create", start: time - 2 },
    { end: time + 1, id: "task-claim", start: time },
  ];
  assert.deepEqual(
    varyPaths(raw, { ts: "time" }, { ...varyContext(raw), windows }),
    raw,
  );
});

void test("a case starts after the millisecond the case before it ended", async () => {
  const end = Date.now() + 5;
  const start = await startAfter([{ end, id: "task-create", start: end - 9 }]);
  assert.ok(start > end, `${String(start)} > ${String(end)}`);
  assert.ok((await startAfter([])) > 0);
});

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** An event ID whose ULID time is `ms`. @param {number} ms @param {string} [tail] */
const eventId = (ms, tail = "0".repeat(16)) =>
  `event_${Array.from(
    { length: 10 },
    (_, index) => CROCKFORD[Math.floor(ms / 32 ** (9 - index)) % 32],
  ).join("")}${tail}`;

/** @param {Array<{ id: string; ts: string }>} events */
const page = (events) => ({ payload: { result: { events } } });

void test("an events page needs ascending event ULIDs whose time is the event's ts", () => {
  const check = caseChecks["event-ids"] ?? (() => ["missing"]);
  const ts = "2026-12-11T12:00:00.500Z";
  const ms = Date.parse(ts);
  const first = { id: eventId(ms), ts };
  const second = { id: eventId(ms, `${"0".repeat(15)}1`), ts };
  assert.deepEqual(check(page([first, second])), []);
  assert.deepEqual(check(page([second, first])), [
    "events.1.id does not follow events.0.id",
  ]);
  assert.deepEqual(check(page([{ id: eventId(0), ts }])), [
    `events.0.id time 0 is not its ts ${String(ms)}`,
  ]);
  assert.deepEqual(check(page([{ id: "event_1", ts }])), [
    "events.0.id is no event ULID",
  ]);
  assert.deepEqual(check(page([])), ["payload.result.events holds no event"]);
});

void test("an expiry is its exact distance from the time it counts from", () => {
  const raw = {
    lease: {
      expiresAt: "2026-12-11T12:15:00.500Z",
      grantedAt: "2026-12-11T12:00:00.500Z",
    },
  };
  const values = new Map([["renewedAt", "2026-12-11T12:00:00.400Z"]]);
  assert.deepEqual(
    varyPaths(
      raw,
      { ["lease.expiresAt"]: "time-after lease.grantedAt" },
      varyContext(raw),
    ),
    {
      lease: { ...raw.lease, expiresAt: "<time:ms@lease.grantedAt+900000ms>" },
    },
  );
  assert.deepEqual(
    varyPaths(
      raw,
      { ["lease.expiresAt"]: "time-after $renewedAt" },
      varyContext(raw, values),
    ),
    { lease: { ...raw.lease, expiresAt: "<time:ms@$renewedAt+900100ms>" } },
  );
});

void test("tokens and cursors get numbered placeholders, and an unknown kind fails", () => {
  const token = `${"a1".repeat(21)}b`;
  const raw = { cursor: "ev1.abc", other: token, token };
  assert.deepEqual(
    varyPaths(raw, { cursor: "cursor", token: "token" }, varyContext(raw)),
    { cursor: "<cursor:1>", other: token, token: "<token:2>" },
  );
  assert.throws(
    () => varyPaths(raw, { token: "secret" }, varyContext(raw)),
    /unknown vary kind secret at token/u,
  );
});

void test("ignored paths become placeholders, with * for every item", () => {
  assert.deepEqual(
    ignorePaths({ a: { b: 1, c: 2 }, list: [{ port: 1 }, { port: 2 }] }, [
      "a.b",
      "list.*.port",
    ]),
    {
      a: { b: "<ignored>", c: 2 },
      list: [{ port: "<ignored>" }, { port: "<ignored>" }],
    },
  );
});

void test("the first difference names its path and both sides", () => {
  assert.equal(firstDifference({ a: [1, 2] }, { a: [1, 2] }), undefined);
  assert.equal(
    firstDifference({ a: { b: 1, c: 2 } }, { a: { b: 1, c: 3 } }),
    "$.a.c: expected 2, got 3",
  );
  assert.equal(firstDifference({ a: 1 }, {}), "$.a: expected 1, got nothing");
});

void test("substitution fills saved values and names one that is missing", () => {
  const values = new Map([["id", "session_1"]]);
  assert.deepEqual(substitute({ argv: ["show", "${id}"] }, values), {
    argv: ["show", "session_1"],
  });
  assert.throws(
    () => substitute("${other}", values),
    /no saved value named other/u,
  );
});

void test("vectors fail without a golden or on a different output; --write records them", () => {
  /** @type {Array<Vector>} */
  const vectors = [
    { expected: { output: "a" }, id: "same", input: 1, kind: "k" },
    { expected: { output: "a" }, id: "other", input: 1, kind: "k" },
    { id: "new", input: 1, kind: "k" },
  ];
  const results = [
    { id: "same", output: "a" },
    { id: "other", output: "b" },
    { id: "new", output: "c" },
  ];
  assert.deepEqual(checkVectors(vectors, results, false), [
    'other: $.output: expected "a", got "b"',
    "new: no golden; record it with --write",
  ]);
  assert.deepEqual(checkVectors(vectors, results, true), []);
  assert.deepEqual(vectors[2]?.expected, { output: "c" });
});

void test("the suite's opcode list is exactly the process-host ABI the Node source declares", () => {
  const contract = readFileSync(
    join(
      repositoryRoot,
      "services/node/src/runtime/process/resource/native-host/protocol/contract.ts",
    ),
    "utf8",
  );
  const block =
    /processHostMessageType = \{([^}]*)\}/u.exec(contract)?.[1] ?? "";
  const declared = [...block.matchAll(/:\s*(0x[0-9a-f_]+|[0-9_]+),/giu)]
    .map((match) => Number((match[1] ?? "").replaceAll("_", "")))
    .toSorted((left, right) => left - right);
  assert.equal(declared.length, 23);
  assert.deepEqual(declared, HOST_ABI_OPCODES);
});

/** @param {ReadonlyArray<Vector>} vectors */
const goldenResults = (vectors) =>
  vectors.map(({ expected, id }) => ({
    id,
    .../** @type {Record<string, unknown>} */ (expected),
  }));

void test("every opcode has a round trip through the codec, read from the messages", () => {
  /** @type {{ vectors: Array<Vector> }} */
  const { vectors } = fixture("host-abi-vectors.json");
  /** @type {{ vectors: Array<Vector> }} */
  const journal = fixture("journal-vectors.json");
  [...vectors, ...journal.vectors].forEach((vector) => {
    assert.notEqual(vector.expected, undefined, `${vector.id} has a golden`);
  });
  const results = goldenResults(vectors);
  assert.deepEqual(missingOpcodes(vectors, results, []), []);
  assert.deepEqual(
    missingOpcodes(vectors, results, ["encode-0x8001-prepared: differs"]),
    [0x80_01],
  );
});

void test("vectors named for an opcode prove nothing when they decode to errors", () => {
  const fabricated = HOST_ABI_OPCODES.flatMap((code) => {
    const name = `0x${code.toString(16).padStart(4, "0")}`;
    return [
      {
        id: `encode-${name}-fake`,
        input: { message: { type: 2 } },
        kind: "host.encode",
      },
      {
        id: `decode-${name}-fake`,
        input: { $bytes: "00" },
        kind: "host.decode",
      },
    ];
  });
  const errors = fabricated.map(({ id }) => ({ error: { name: "Bogus" }, id }));
  assert.deepEqual(missingOpcodes(fabricated, errors, []), HOST_ABI_OPCODES);
});

/** @returns {{ cases: Array<OperationCase> }} */
const operationCases = () => fixture("operation-cases.json");

void test("each operation case has a golden that holds what it sent and got back", () => {
  const { cases } = operationCases();
  const ids = cases.map(({ id }) => id);
  assert.equal(new Set(ids).size, ids.length);
  const operations = new Set(
    cases.flatMap(({ expected, id }) => {
      const wire = /** @type {{ wire?: unknown }} */ (expected).wire;
      assert.ok(Array.isArray(wire) && wire.length > 0, `${id} has a wire`);
      return coveredOperations(wire);
    }),
  );
  assert.ok(
    operations.size >= MINIMUM_OPERATIONS,
    `${String(operations.size)} operations`,
  );
  cases.forEach(({ checks = [], expected, id, method, vary = {} }) => {
    Object.entries(vary).forEach(([path, kind]) => {
      assert.match(kind, /^(?:cursor|digest|time|time-after \S+|token)$/u, id);
      assert.notEqual(at(expected, path), undefined, `${id} ${path}`);
    });
    checks.forEach((name) => {
      assert.ok(Object.hasOwn(caseChecks, name), `${id} ${name}`);
    });
    if (method === "events.read") assert.deepEqual(checks, ["event-ids"], id);
  });
});

void test("the live Node reads back the cursor it handed out", () => {
  const { cases } = operationCases();
  const start = cases.find(({ id }) => id === "events-read-start");
  assert.equal(start?.save?.eventsCursor, "payload.result.next");
  const resume = cases.find(
    ({ parameters }) => at(parameters, "since") === "${eventsCursor}",
  );
  assert.equal(resume?.method, "events.read");
  assert.equal(at(resume?.expected, "payload.ok"), true);
});

void test("an operation refused before its handler ran never counts as covered", () => {
  assert.deepEqual(
    coveredOperations([
      { code: "authentication_failed", operation: "session.list", status: 401 },
      { code: "protocol_incompatible", operation: "session.list", status: 426 },
      { code: "command_not_implemented", operation: "a.b", status: 404 },
      { code: "frame_invalid", operation: "c.d", status: 400 },
      { code: "proxy_failed", operation: "e.f", status: 502 },
      { operation: "g.h", status: 0 },
      { code: "internal_error", operation: "i.j", status: 500 },
      { code: "internal_error", operation: "k.l", status: 409 },
      { operation: "m.n", status: 503 },
      { code: "resource_not_found", operation: "goal.show", status: 404 },
      { operation: "session.list", status: 200 },
      { request: "GET /health", status: 200 },
    ]),
    ["goal.show", "session.list"],
  );
});

void test("the HTTP output keeps the whole envelope and its Content-Type; the CLI output keeps text on stderr", () => {
  const text = JSON.stringify({
    correlationId: "request_a",
    kind: "response",
    messageId: "response_b",
    payload: { ok: true },
  });
  assert.deepEqual(
    httpOutput({ contentType: "text/plain", status: 200, text }),
    { ...JSON.parse(text), contentType: "text/plain", status: 200 },
  );
  assert.deepEqual(
    cliOutput({ exit: 1, stderr: "warning: slow\n", stdout: "{}" }),
    { exit: 1, stderr: "warning: slow\n", stdout: {} },
  );
});

/** @param {import("node:http").RequestListener} listener */
const listen = async (listener) => {
  const server = createServer(listener);
  await /** @type {Promise<void>} */ (
    new Promise((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        resolve();
      });
    })
  );
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return { origin: `http://127.0.0.1:${String(port)}`, server };
};

void test("the recorder forwards the Node's Content-Type and records each answer", async () => {
  const upstream = await listen((_request, response) => {
    response.writeHead(404, { ["content-type"]: "text/x-node" });
    response.end(
      '{"payload":{"error":{"code":"resource_not_found"},"ok":false}}',
    );
  });
  const recorder = await startRecorder(upstream.origin);
  try {
    const answer = await globalThis.fetch(`${recorder.origin}/v1/operation`, {
      body: '{"payload":{"method":"goal.show"}}',
      method: "POST",
    });
    // The exchange holds its answer before the answer reaches the client.
    assert.equal(answer.headers.get("content-type"), "text/x-node");
    assert.deepEqual(recorder.take(), [
      { code: "resource_not_found", operation: "goal.show", status: 404 },
    ]);
    await answer.text();
  } finally {
    upstream.server.close();
    await recorder.close();
  }
});

void test("a Node that dies by a signal stops at once, and one that cannot start rejects", async () => {
  const dying = startNode(
    {
      node: [
        process.execPath,
        "-e",
        'process.stdout.write("{}\\n"); setTimeout(() => process.kill(process.pid, "SIGKILL"), 50);',
        "--",
      ],
    },
    { ["PATH"]: process.env.PATH ?? "" },
  );
  await dying.ready;
  await new Promise((resolve) => {
    globalThis.setTimeout(resolve, 300);
  });
  await dying.stop();
  const missing = startNode({ node: ["/nonexistent/maia-node"] }, {});
  await assert.rejects(missing.ready, { code: "ENOENT" });
  await missing.stop();
});

void test("the probe never sees the caller's environment", async () => {
  const results = await probeResults(
    {
      cli: [],
      node: [],
      probe: [
        process.execPath,
        "-e",
        'process.stdout.write(JSON.stringify({ results: [{ id: "env", output: [Object.keys(process.env).sort(), process.env.PATH] }] }))',
      ],
    },
    [],
  );
  assert.deepEqual(results, [
    {
      id: "env",
      output: [["LANG", "PATH"], `${dirname(process.execPath)}:/usr/bin:/bin`],
    },
  ]);
});

void test("a failed case says what its output reported", () => {
  assert.equal(detailOf({ exit: 0, status: 200 }), "");
  assert.equal(
    detailOf({ exit: 70, stdout: "node unavailable\n" }),
    '; stdout "node unavailable\\n"',
  );
  assert.equal(
    detailOf({
      exit: 70,
      stderr: "boom",
      stdout: { error: { code: "repository_invalid" } },
    }),
    '; stdout {"error":{"code":"repository_invalid"}}; stderr "boom"',
  );
  assert.equal(detailOf({ stderr: "x".repeat(900) }).length, 402);
});

void test("the native target fails with its reason, not a pass", () => {
  assert.throws(() => targetFor("native"), { message: NATIVE_UNAVAILABLE });
  const native = runCommand({
    arguments: ["scripts/quality/test-diff.mjs", "--target", "native"],
    command: process.execPath,
    cwd: repositoryRoot,
  });
  assert.equal(native.status, 1);
  assert.equal(native.stderr.trim(), `test:diff: ${NATIVE_UNAVAILABLE}`);
  const unnamed = runCommand({
    arguments: ["scripts/quality/test-diff.mjs"],
    command: process.execPath,
    cwd: repositoryRoot,
  });
  assert.equal(unnamed.status, 2);
  assert.match(unnamed.stderr, /--target node\|native/u);
});

void test("the suite finds the Node's connection file where the Node's platform puts it", (context) => {
  const root = join(tmpdir(), `test-diff-connection-${String(process.pid)}`);
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  const environment = {
    ["TMPDIR"]: join(root, "tmp"),
    ["XDG_RUNTIME_DIR"]: join(root, "xdg"),
  };
  const identity = String(process.getuid?.() ?? "");
  /** @param {string} runtimeRoot */
  const place = (runtimeRoot) => {
    rmSync(root, { force: true, recursive: true });
    const file = join(runtimeRoot, "0123456789abcdef", "connection.json");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "{}");
    return file;
  };
  // Linux: the runtime folder under XDG_RUNTIME_DIR.
  const linux = place(join(root, "xdg", "maia"));
  assert.equal(connectionFile(environment, "linux"), linux);
  // macOS: the system temporary folder, named for the user.
  const darwin = place(join(root, "tmp", `maia-${identity}`));
  assert.equal(connectionFile(environment, "darwin"), darwin);
});

/**
 * A node.status output with or without the executor host, as the golden
 * holds it (`<ignored>`) and as the Node sent it.
 * @param {boolean} reported
 */
const statusOutput = (reported) => {
  const result = reported
    ? { executorHost: { sandbox: "bwrap" }, lifecycle: "ready" }
    : { lifecycle: "ready" };
  const raw = { payload: { result } };
  return {
    actual: ignorePaths(raw, ["payload.result.executorHost"]),
    raw,
  };
};
const statusGolden = {
  payload: { result: { executorHost: "<ignored>", lifecycle: "ready" } },
};
const linuxOnly = { ["payload.result.executorHost"]: ["linux"] };

void test("a field present on listed platforms fails when it is missing on one of them", () => {
  const failure = caseFailure({
    ...statusOutput(false),
    expected: statusGolden,
    platform: "linux",
    presentOn: linuxOnly,
  });
  assert.match(String(failure), /payload\.result\.executorHost/u);
  assert.equal(
    caseFailure({
      ...statusOutput(true),
      expected: statusGolden,
      platform: "linux",
      presentOn: linuxOnly,
    }),
    undefined,
  );
});

void test("a field present on listed platforms may be missing on any other", () => {
  assert.equal(
    caseFailure({
      ...statusOutput(false),
      expected: statusGolden,
      platform: "darwin",
      presentOn: linuxOnly,
    }),
    undefined,
  );
});

void test("a field present on listed platforms fails when it shows up on another", () => {
  assert.match(
    String(
      caseFailure({
        ...statusOutput(true),
        expected: statusGolden,
        platform: "darwin",
        presentOn: linuxOnly,
      }),
    ),
    /payload\.result\.executorHost: present on darwin, which presentOn does not list/u,
  );
});

void test("the node.status executor host is present on exactly the platforms whose Node sends it", () => {
  const source = readFileSync(
    join(repositoryRoot, "services/node/src/application/status/node-status.ts"),
    "utf8",
  );
  const start = source.indexOf("export const nodeExecutorHost = (");
  assert.ok(start >= 0, "nodeExecutorHost is gone; follow its rule here");
  const body = source.slice(
    start,
    source.indexOf(": Effect.undefined;", start),
  );
  const sending = [...body.matchAll(/process\.platform === "(\w+)"/gu)].map(
    ([, platform]) => String(platform),
  );
  /** @type {{ cases: ReadonlyArray<{ expected?: unknown; id: string; presentOn?: Readonly<Record<string, ReadonlyArray<string>>> }> }} */
  const fixture = JSON.parse(
    readFileSync(
      join(repositoryRoot, "scripts/quality/fixtures/operation-cases.json"),
      "utf8",
    ),
  );
  const status = fixture.cases.find(({ id }) => id === "node-status");
  assert.deepEqual(status?.presentOn, {
    ["payload.result.executorHost"]: sending,
  });
  assert.deepEqual(sending, ["linux"]);
});
