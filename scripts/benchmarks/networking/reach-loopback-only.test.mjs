import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { runCommand } from "../../lib/process.mjs";
import {
  FEATURE_SOURCE_PATHS,
  listOperationSourcePaths,
} from "../../quality/registry/registry-parity.mjs";
import {
  environment as caseEnvironment,
  record as healthyRecord,
  world,
} from "../stories/cases/reach-loopback-only/index.mjs";
import { copied } from "../stories/verifier-cases.mjs";

import {
  answerFrom,
  GATEWAY_KEY,
  openingOf,
  RECORD_FORMAT,
  recordOf,
  SECRET_VALUE,
  valuesOf,
} from "./reach-loopback-only.mjs";

/**
 * The listener story's own checks: the verifier's literal list of
 * `loopbackOnly` methods against the protocol registry, and how the
 * runner records an answer, down to the recording a failed run saves.
 */

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../../..");
const verifier = readFileSync(
  join(here, "../stories/verifiers/reach-loopback-only.mjs"),
  "utf8",
);

/**
 * Every operation descriptor source the protocol registry compiles in, as
 * the registry parity check lists them: each feature source
 * (`FEATURE_SOURCE_PATHS`) and each one-file-per-operation source
 * (`listOperationSourcePaths`), keyed by path. A missing file fails the
 * read.
 * @type {ReadonlyMap<string, string>}
 */
const featureSources = new Map(
  [...FEATURE_SOURCE_PATHS, ...listOperationSourcePaths(root)].map((path) => [
    path,
    readFileSync(join(root, path), "utf8"),
  ]),
);
const featureTexts = [...featureSources.values()];

/** A descriptor's `method:` line, as every protocol source writes one. */
const DESCRIPTOR_METHOD = /^\s*method: "([^"]+)",?$/gmu;

/** The methods whose descriptors `texts` declare. @param {Iterable<string>} texts */
const declaredIn = (texts) =>
  new Set(
    [...texts].flatMap((text) =>
      [...text.matchAll(DESCRIPTOR_METHOD)].map(([, method = ""]) => method),
    ),
  );

/**
 * Every production TypeScript text under the protocol's source folder,
 * walked here apart from the parity check's own lists: no test, spec,
 * declaration or `testing` folder.
 * @param {string} folder @returns {string[]}
 */
const protocolTexts = (folder) =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory())
      return entry.name === "testing" ? [] : protocolTexts(path);
    return entry.isFile() &&
      entry.name.endsWith(".ts") &&
      !/\.(?:test|spec|d)\.ts$/u.test(entry.name)
      ? [readFileSync(path, "utf8")]
      : [];
  });

/**
 * `text` with `loopbackOnly: true` added to the projections of `method`'s
 * descriptor. @param {string} text @param {string} method
 */
const markedLoopbackOnly = (text, method) =>
  text.replace(
    new RegExp(
      `(method: "${method.replaceAll(".", "\\.")}",[\\s\\S]*?projections: \\{)`,
      "u",
    ),
    "$1\n      loopbackOnly: true,",
  );

/**
 * The sources, with `method` marked for loopback alone in the one at `path`.
 * @param {string} path @param {string} method @returns {string[]}
 */
const plantedAt = (path, method) => {
  const source = featureSources.get(path) ?? "";
  const marked = markedLoopbackOnly(source, method);
  assert.notEqual(marked, source, `no descriptor of ${method} in ${path}`);
  return [...featureSources].map(([name, text]) =>
    name === path ? marked : text,
  );
};

/**
 * The methods whose descriptor marks `loopbackOnly: true` in a feature
 * text: each `method:` up to the next one holds its projections.
 * @param {ReadonlyArray<string>} texts @returns {string[]}
 */
const registryMethods = (texts) =>
  texts
    .flatMap((text) =>
      text
        .split(/^\s*method: /mu)
        .slice(1)
        .flatMap((descriptor) => {
          const method = /^"([^"]+)"/u.exec(descriptor)?.[1];
          return method !== undefined &&
            /\bloopbackOnly: true\b/u.test(descriptor)
            ? [method]
            : [];
        }),
    )
    .toSorted();

/** The verifier's literal `LOOPBACK_ONLY` list, from its source. @param {string} source @returns {string[]} */
const verifierMethods = (source) => {
  const list = /const LOOPBACK_ONLY = \[([^\]]*)\];/u.exec(source)?.[1] ?? "";
  return [...list.matchAll(/"([^"]+)"/gu)].map(([, method = ""]) => method);
};

/**
 * The parity check: the verifier's literal list equals the registry's
 * `loopbackOnly` methods, sorted, with nothing extra and nothing missing.
 * @param {string} source @param {ReadonlyArray<string>} texts
 */
const assertParity = (source, texts) => {
  assert.deepEqual(verifierMethods(source), registryMethods(texts));
};

void test("the verifier's literal list is exactly the registry's 19 loopback-only methods", () => {
  assert.equal(registryMethods(featureTexts).length, 19);
  assertParity(verifier, featureTexts);
});

void test("a 20th loopback-only descriptor in the registry fails the parity", () => {
  const planted = [
    ...featureTexts,
    'export const X = [\n  {\n    method: "fake.planted.confirm",\n    projections: {\n      loopbackOnly: true,\n    },\n  },\n];\n',
  ];
  assert.equal(registryMethods(planted).length, 20);
  assert.throws(() => {
    assertParity(verifier, planted);
  }, /fake\.planted\.confirm/u);
});

void test("a loopback-only mark in a nested feature source fails the parity", () => {
  const planted = plantedAt(
    "packages/protocol/src/harness/install/feature.ts",
    "harness.install.preview",
  );
  assert.equal(registryMethods(planted).length, 20);
  assert.throws(() => {
    assertParity(verifier, planted);
  }, /harness\.install\.preview/u);
});

void test("a loopback-only mark in a one-file-per-operation source fails the parity", () => {
  const planted = plantedAt(
    "packages/protocol/src/board/operations/owner/delegate-confirm.ts",
    "board.task.delegate.confirm",
  );
  assert.equal(registryMethods(planted).length, 20);
  assert.throws(() => {
    assertParity(verifier, planted);
  }, /board\.task\.delegate\.confirm/u);
});

void test("the parity reads every source that declares an operation", () => {
  const operations = listOperationSourcePaths(root);
  assert.ok(operations.length > 0);
  assert.ok(
    featureSources.has("packages/protocol/src/container/portfolio-feature.ts"),
  );
  assert.ok(
    featureSources.has(
      "packages/protocol/src/board/operations/owner/delegate-confirm.ts",
    ),
  );
  assert.deepEqual(
    [...declaredIn(featureTexts)].toSorted(),
    [
      ...declaredIn(protocolTexts(join(root, "packages/protocol/src"))),
    ].toSorted(),
  );
});

void test("a method dropped from the verifier's literal fails the parity", () => {
  const dropped = verifier.replace('  "secret.set.confirm",\n', "");
  assert.equal(verifierMethods(dropped).length, 18);
  assert.throws(() => {
    assertParity(dropped, featureTexts);
  }, /secret\.set\.confirm/u);
});

void test("a recorded answer that showed a value keeps its status and that flag alone", () => {
  const text = JSON.stringify({
    payload: {
      ok: true,
      result: {
        commandId: "listener-gateway-1",
        echoed: GATEWAY_KEY,
        method: "connection.gateway.create",
        token: "fake-token",
      },
    },
  });
  assert.deepEqual(
    answerFrom({ status: 200, text }, [GATEWAY_KEY, SECRET_VALUE]),
    { status: 200, valueShown: true },
  );
});

/** A gateway create's answer with its embedded receipt and a field the record drops. */
const GATEWAY_ANSWER = JSON.stringify({
  payload: {
    ok: true,
    result: {
      commandId: "listener-gateway-1",
      delivery: "new",
      method: "connection.gateway.create",
      receipt: {
        actorId: "actor_fake",
        commandId: "listener-gateway-1",
        method: "connection.gateway.create",
        receiptId: "receipt_fake_gateway",
        state: "succeeded",
        target: { id: "connection_fake_gateway", type: "connection" },
      },
      token: "fake-token",
    },
  },
});

void test("a clean answer keeps the result fields the record names, its embedded receipt's ID, actor and target among them", () => {
  assert.deepEqual(
    answerFrom({ status: 200, text: GATEWAY_ANSWER }, [GATEWAY_KEY]),
    {
      result: {
        commandId: "listener-gateway-1",
        delivery: "new",
        method: "connection.gateway.create",
        receiptActorId: "actor_fake",
        receiptCommandId: "listener-gateway-1",
        receiptMethod: "connection.gateway.create",
        receiptReceiptId: "receipt_fake_gateway",
        receiptState: "succeeded",
        receiptTargetId: "connection_fake_gateway",
        receiptTargetType: "connection",
      },
      status: 200,
      valueShown: false,
    },
  );
});

void test("an embedded receipt with no ID, actor or target keeps each as the empty string, and a result with no receipt keeps none", () => {
  const withoutId =
    /** @type {{ payload: { result: Record<string, unknown> & { receipt: Record<string, unknown> } } }} */ (
      JSON.parse(GATEWAY_ANSWER)
    );
  ["receiptId", "actorId", "target"].forEach((field) => {
    Reflect.deleteProperty(withoutId.payload.result.receipt, field);
  });
  const kept = answerFrom({ status: 200, text: JSON.stringify(withoutId) }, [
    GATEWAY_KEY,
  ]).result;
  [
    "receiptReceiptId",
    "receiptActorId",
    "receiptTargetId",
    "receiptTargetType",
  ].forEach((field) => {
    assert.equal(kept?.[field], "");
    assert.ok(JSON.stringify(kept).includes(`"${field}":""`));
  });
  Reflect.deleteProperty(withoutId.payload.result, "receipt");
  const bare = answerFrom({ status: 200, text: JSON.stringify(withoutId) }, [
    GATEWAY_KEY,
  ]).result;
  assert.equal(bare !== undefined && "receiptReceiptId" in bare, false);
});

void test("a run's record is of format 2, the format the verifier reads", () => {
  assert.equal(RECORD_FORMAT, 2);
  assert.deepEqual(recordOf({ api: "127.0.0.1:41001" }), {
    api: "127.0.0.1:41001",
    format: 2,
  });
  assert.equal(
    /const RECORD_FORMAT = (\d+);/u.exec(verifier)?.[1],
    String(RECORD_FORMAT),
  );
});

/** A fake App key's first body line. */
const KEY_LINE_ONE =
  "fakeLineOnePartA123+fakeLineOnePartB456/fakeLineOnePartC789+end=";
/** A fake App key's second body line, `+` and `/` splitting its runs below the recorder's redaction length. */
const KEY_LINE_TWO =
  "fakeLineTwoPartA123+fakeLineTwoPartB456/fakeLineTwoPartC789+end=";
/** The PEM label, joined at runtime so the source holds no key header. */
const PEM_LABEL = ["PRIVATE", "KEY"].join(" ");
/** A fake App key in PEM, plainly fake parts. */
const FAKE_PEM = `-----BEGIN ${PEM_LABEL}-----\n${KEY_LINE_ONE}\n${KEY_LINE_TWO}\n-----END ${PEM_LABEL}-----\n`;

void test("the values no answer may show hold every body line of the App key and each loopback preview's proof", () => {
  const values = valuesOf({ githubKey: FAKE_PEM }, "fake-bearer", {
    ["node.reach.preview"]: { proof: "fake-proof-reach" },
    ["secret.set.preview"]: { name: "listener-secret" },
  });
  assert.ok(values.includes("fake-proof-reach"));
  assert.ok(values.includes(KEY_LINE_ONE) && values.includes(KEY_LINE_TWO));
  assert.equal(
    values.some((value) => value.startsWith("-----")),
    false,
  );
  assert.equal(values.length, 7);
});

/** The scratch bearer's shape: 32 bytes in base64url, 43 characters, no digit, which generic redaction keeps. */
const BEARER_SHAPED = Buffer.alloc(32, 0).toString("base64url");

/** The values of a run with the fake key and the bearer-shaped token. */
const KEY_VALUES = valuesOf({ githubKey: FAKE_PEM }, BEARER_SHAPED, {});

/** A listener refusal of `secret.set.confirm` as JSON source, its code and message given as JSON string source. @param {string} code @param {string} message */
const refusalText = (code, message) =>
  `{"payload":{"ok":false,"error":{"code":${code},"message":${message}}}}`;

/** `value` with its first character written as a JSON escape. @param {string} value */
const escaped = (value) =>
  `${String.raw`\u`}${(value.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}${value.slice(1)}`;

/** The listener's words for `secret.set.confirm`, as JSON string source. */
const REFUSED =
  "secret.set.confirm is not served on the private-network listener; run it from loopback or over SSH.";

void test("an answer that shows a sent value JSON-escaped, in its message or its code, keeps its status and that flag alone", () => {
  [
    refusalText('"role_denied"', `"${REFUSED} ${escaped(BEARER_SHAPED)}"`),
    refusalText('"role_denied"', `"bad ${escaped(GATEWAY_KEY)}"`),
    refusalText(`"${escaped(GATEWAY_KEY)}"`, `"${REFUSED}"`),
  ].forEach((text) => {
    assert.deepEqual(answerFrom({ status: 403, text }, KEY_VALUES), {
      status: 403,
      valueShown: true,
    });
  });
});

void test("an answer that shows the App key's second line keeps its status and that flag alone", () => {
  assert.deepEqual(
    answerFrom(
      {
        status: 403,
        text: refusalText('"role_denied"', `"${REFUSED} ${KEY_LINE_TWO}"`),
      },
      KEY_VALUES,
    ),
    { status: 403, valueShown: true },
  );
});

void test("an answer that shows a sent value encoded, in hex, base64 or percent-encoding, keeps its status and that flag alone", () => {
  [
    Buffer.from(BEARER_SHAPED).toString("hex"),
    Buffer.from(BEARER_SHAPED).toString("hex").toUpperCase(),
    Buffer.from(GATEWAY_KEY).toString("base64"),
    `fake-${Buffer.from(GATEWAY_KEY).toString("base64url")}`,
    GATEWAY_KEY.replaceAll("-", "%2D"),
    encodeURIComponent(`${GATEWAY_KEY}/`),
  ].forEach((echo) => {
    assert.deepEqual(
      answerFrom(
        {
          status: 403,
          text: refusalText('"role_denied"', `"${REFUSED} ${echo}"`),
        },
        KEY_VALUES,
      ),
      { status: 403, valueShown: true },
      echo,
    );
  });
});

/** A piped confirmation whose result holds the bearer-shaped value in a field the record does not name. */
const CONFIRMED_WITH_NOTE = {
  argv: ["enable", "--confirm-stdin"],
  code: 0,
  result: {
    method: "node.reach.confirm",
    note: BEARER_SHAPED,
    receiptId: "receipt_fake_open",
  },
};

/** The dry-run whose preview named its command. */
const PREVIEWED = {
  argv: ["enable", "127.0.0.2:41000", "--dry-run"],
  code: 0,
  result: { commandId: "command_fake_preview" },
};

void test("the opening's record keeps the confirmation's named result fields alone, and flags a sent value in them", () => {
  const [previewed, confirmed] = [PREVIEWED, CONFIRMED_WITH_NOTE];
  assert.deepEqual(openingOf(previewed, confirmed, KEY_VALUES), {
    argv: confirmed.argv,
    code: 0,
    previewCommandId: "command_fake_preview",
    result: { method: "node.reach.confirm", receiptId: "receipt_fake_open" },
    valueShown: false,
  });
  assert.deepEqual(
    openingOf(
      previewed,
      { ...confirmed, result: { receiptId: BEARER_SHAPED } },
      KEY_VALUES,
    ),
    {
      argv: confirmed.argv,
      code: 0,
      previewCommandId: "command_fake_preview",
      valueShown: true,
    },
  );
});

void test("the opening's record names the command its dry-run's preview named, and no more of that preview", () => {
  const confirmed = {
    argv: ["enable", "--confirm-stdin"],
    code: 0,
    result: { method: "node.reach.confirm", receiptId: "receipt_fake_open" },
  };
  const previewed = {
    argv: ["enable", "127.0.0.2:41000", "--dry-run"],
    code: 0,
    result: {
      commandId: "command_fake_preview",
      method: "node.reach.preview",
      proof: "fake-proof",
    },
  };
  assert.deepEqual(openingOf(previewed, confirmed, []), {
    ...confirmed,
    previewCommandId: "command_fake_preview",
    valueShown: false,
  });
  assert.deepEqual(
    openingOf({ argv: ["enable", "--dry-run"], code: 64 }, confirmed, []),
    { ...confirmed, previewCommandId: "", valueShown: false },
  );
});

void test("a recorded refusal keeps its status, code and message, and shows no value", () => {
  const text = JSON.stringify({
    payload: {
      error: {
        code: "role_denied",
        message:
          "editor.list is not served on the private-network listener; run it from loopback or over SSH.",
      },
      ok: false,
    },
  });
  assert.deepEqual(answerFrom({ status: 403, text }, [SECRET_VALUE]), {
    code: "role_denied",
    message:
      "editor.list is not served on the private-network listener; run it from loopback or over SSH.",
    status: 403,
    valueShown: false,
  });
  assert.deepEqual(answerFrom({ status: 0, text: "" }, [SECRET_VALUE]), {
    status: 0,
    valueShown: false,
  });
});

/** The stand-in CLI the story cases' verifier reads its world through. */
const FAKE_MAIA = join(root, "scripts/fixtures/bench-stories/fake-maia.sh");

/**
 * `world` as the stand-in CLI's replies, in a new folder under `folder`.
 * @param {string} folder @param {ReadonlyArray<readonly [string, { body: unknown; status?: number }]>} replies
 */
const repliesIn = (folder, replies) => {
  const at = join(folder, "replies");
  mkdirSync(at);
  replies.forEach(([key, { body, status = 0 }]) => {
    const file = join(at, key.replaceAll(" ", "_"));
    writeFileSync(
      `${file}.json`,
      typeof body === "string" ? body : JSON.stringify(body),
    );
    if (status !== 0) writeFileSync(`${file}.status`, String(status));
  });
  return at;
};

/** A plainly fake value the run sent, which an answer echoes. */
const MARKER = ["fake", "echo", "marker", "8901"].join("-");
/** The values the failed run's answer echoes. */
const ECHOED = [MARKER, GATEWAY_KEY, BEARER_SHAPED];

/** The values the run held: `MARKER` and `valuesOf` on a fake key and the bearer-shaped token. */
const RUN_VALUES = [
  MARKER,
  ...valuesOf(
    { githubKey: "fake-key-head\nfake-key-line\n" },
    BEARER_SHAPED,
    {},
  ),
];

/**
 * The healthy record with the listener's `secret.set.confirm` probe
 * answered by a 403 whose words echo `ECHOED`, as the runner records it
 * (`answerFrom` on `RUN_VALUES`).
 */
const echoingRecord = () => {
  const text = JSON.stringify({
    payload: {
      error: {
        code: "role_denied",
        message: `secret.set.confirm is not served on the private-network listener; run it from loopback or over SSH. ${ECHOED.join(" ")}`,
      },
      ok: false,
    },
  });
  const run = copied(healthyRecord);
  run.probes = run.probes.map((probe) =>
    probe.method === "secret.set.confirm"
      ? {
          method: probe.method,
          where: "listener",
          ...answerFrom({ status: 403, text }, RUN_VALUES),
          sent: probe.sent,
        }
      : probe,
  );
  return run;
};

/** The program a child runs: the story's `runVerifier`, printing why it failed. */
const RUN_VERIFIER = `
const { runVerifier } = await import(${JSON.stringify(join(here, "../harness/verified-story.mjs"))});
const [environment, own] = JSON.parse(process.argv[1]);
const fixture = { environment: { PATH: process.env.PATH, ...environment }, repository: ${JSON.stringify(root)} };
await runVerifier(fixture, "reach-loopback-only", own).then(
  () => console.log("passed"),
  (error) => console.log(String(error)),
);
`;

/** The variable that tells the verifier it judges the committed fixture. */
const PRE_FORMAT_FIXTURE = "MAIA_BENCH_PRE_FORMAT_FIXTURE";

/**
 * The verifier's environment beyond the CLI: the cases' stand-in `/proc`,
 * and the fixture mode (`PRE_FORMAT_FIXTURE`) when `fixture` names a
 * fixture, as the verifier cases' harness does; a run's never does.
 * @param {string | undefined} fixture
 */
const verifierEnvironment = (fixture) => {
  const { [PRE_FORMAT_FIXTURE]: _, ...live } = caseEnvironment();
  return fixture === undefined
    ? live
    : { ...live, [PRE_FORMAT_FIXTURE]: fixture };
};

/** The committed fixture, as the cases' harness names it. */
const COMMITTED_FIXTURE = caseEnvironment()[PRE_FORMAT_FIXTURE];

/**
 * Runs the story's verifier as a run does (`runVerifier`), recording into
 * `records` (`MAIA_BENCH_RECORDS`; an empty name records nothing), on the
 * cases' world and the record at `expected`, in the fixture mode `fixture`
 * names, if any; returns what the child printed.
 * @param {string} scratch @param {Readonly<{ expected: string; fixture?: string; records?: string }>} options
 */
const recordedVerdict = (scratch, { expected, fixture, records = "" }) => {
  const cli = join(scratch, "maia");
  writeFileSync(cli, `#!/bin/sh\nexec /bin/sh "${FAKE_MAIA}" "$@"\n`, {
    mode: 0o755,
  });
  const environment = {
    ["FAKE_MAIA_REPLIES"]: repliesIn(scratch, world),
    ["MAIA_BENCH_CLI"]: cli,
    ...verifierEnvironment(fixture),
  };
  return runCommand({
    arguments: [
      "--input-type=module",
      "--eval",
      RUN_VERIFIER,
      JSON.stringify([environment, { ["MAIA_BENCH_EXPECTED"]: expected }]),
    ],
    command: process.execPath,
    cwd: scratch,
    environment: { ["MAIA_BENCH_RECORDS"]: records },
    timeoutMilliseconds: 120_000,
  }).stdout;
};

/** No echoed value in any text of `saved`, keyed by the place that holds it. @param {Readonly<Record<string, string>>} saved */
const assertNoEcho = (saved) => {
  Object.entries(saved).forEach(([where, text]) => {
    ECHOED.forEach((value, index) => {
      assert.equal(
        text.includes(value),
        false,
        `${where} holds echo ${String(index)}`,
      );
    });
  });
};

/** The live receipt rows of the cases' world. */
const liveRows = () => {
  const [, reply] =
    world.find(([key]) => key === "receipt list --limit 32") ?? [];
  const { items } =
    /** @type {{ result: { items: Array<Record<string, unknown>> } }} */ (
      /** @type {{ body: unknown }} */ (reply).body
    ).result;
  return items;
};

/**
 * What a format 2 run keeps of a control's embedded receipt: its live
 * row's receipt ID and target, and the operator's actor.
 * @param {ReadonlyArray<Record<string, unknown>>} rows @param {Readonly<{ method?: unknown; sent?: unknown }>} control
 */
const ownedOf = (rows, control) => {
  const live = rows.find(
    (row) => row.commandId === control.sent && row.method === control.method,
  );
  const target = /** @type {{ id?: unknown; type?: unknown }} */ (
    live?.target ?? {}
  );
  return {
    receiptActorId: "actor_local_user",
    receiptReceiptId: live?.receiptId,
    receiptTargetId: target.id,
    receiptTargetType: target.type,
  };
};

/**
 * The healthy record as a run of format 2 writes it: the format, the piped
 * preview's command, which the opening receipt names, the time before the
 * confirmation (the opening receipt's own), the opening answer's
 * `valueShown` false, and each embedded receipt's ID and target, its live
 * row's, and actor, the operator's.
 */
const formatTwoRecord = () => {
  const rows = liveRows();
  const run = { ...copied(healthyRecord), format: RECORD_FORMAT };
  const opening = rows.find(
    (row) => row.receiptId === run.reach.result?.receiptId,
  );
  run.reach.previewCommandId = opening?.commandId;
  run.reach.notBefore = opening?.createdAt;
  run.reach.valueShown = false;
  run.controls = run.controls.map((control) =>
    control.result?.receiptCommandId === undefined
      ? control
      : {
          ...control,
          result: { ...control.result, ...ownedOf(rows, control) },
        },
  );
  return run;
};

/**
 * The verdict on `run`, written as a run's record, in the fixture mode
 * `fixture` names, if any; the scratch folder goes after.
 * @param {unknown} run @param {string} [fixture]
 */
const verdictOn = (run, fixture) => {
  const scratch = mkdtempSync(join(tmpdir(), "maia-reach-format-"));
  try {
    const expected = join(scratch, "reach-loopback-only-run.json");
    writeFileSync(expected, JSON.stringify(run), { mode: 0o600 });
    return recordedVerdict(scratch, { expected, fixture }).trim();
  } finally {
    rmSync(scratch, { force: true, recursive: true });
  }
};

void test("a run's format 2 record that keeps the preview's command and each embedded receipt's ID, right, passes", () => {
  const run = formatTwoRecord();
  assert.ok(typeof run.reach.previewCommandId === "string");
  assert.equal(
    run.controls.filter((control) => control.result?.receiptReceiptId).length,
    5,
  );
  assert.equal(verdictOn(run), "passed");
});

/**
 * The format 2 record with the tools control as the runner records an
 * answer whose embedded receipt, under the control's own command and live
 * receipt ID, names `fields` instead; the receipt list stays unchanged.
 * @param {Record<string, unknown>} fields
 */
const toolsAnswered = (fields) => {
  const run = formatTwoRecord();
  const live = liveRows().find(
    (row) => row.method === "session.tools.set.confirm",
  );
  const receipt = {
    actorId: "actor_local_user",
    commandId: live?.commandId,
    method: live?.method,
    receiptId: live?.receiptId,
    state: "succeeded",
    target: live?.target,
    ...fields,
  };
  const text = JSON.stringify({
    payload: {
      ok: true,
      result: { delivery: "new", method: live?.method, receipt },
    },
  });
  run.controls = run.controls.map((control) =>
    control.method === live?.method
      ? { ...control, ...answerFrom({ status: 200, text }, []) }
      : control,
  );
  return run;
};

void test("an embedded receipt on another Session or by another actor reaches the verifier through the runner and fails it", () => {
  assert.equal(verdictOn(toolsAnswered({})), "passed");
  assert.match(
    verdictOn(
      toolsAnswered({ target: { id: "session_other", type: "session" } }),
    ),
    /loopback answered session\.tools\.set\.confirm with an embedded receipt on session:session_other, not its live row's session:session_\w+ of command listener-tools-1/u,
  );
  assert.match(
    verdictOn(toolsAnswered({ actorId: "actor_other" })),
    /loopback answered session\.tools\.set\.confirm with an embedded receipt by actor_other, not the operator's actor_local_user/u,
  );
});

void test("a live run's record with its format removed, or with format 1, fails: only the committed fixture is exempt", () => {
  const unformatted = formatTwoRecord();
  Reflect.deleteProperty(unformatted, "format");
  assert.match(
    verdictOn(unformatted),
    /the run's record names no format, not format 2: only the committed fixture from before it, named by MAIA_BENCH_PRE_FORMAT_FIXTURE, may/u,
  );
  assert.match(
    verdictOn({ ...copied(healthyRecord), format: 1 }),
    /the run's record is format 1, which this verifier does not read: a run records format 2/u,
  );
});

void test("the committed fixture passes in the fixture mode, and a changed fixture named there does not", () => {
  assert.equal(verdictOn(copied(healthyRecord), COMMITTED_FIXTURE), "passed");
  const scratch = mkdtempSync(join(tmpdir(), "maia-reach-fixture-"));
  try {
    const fixture = /** @type {{ record: Record<string, unknown> }} */ (
      JSON.parse(readFileSync(COMMITTED_FIXTURE, "utf8"))
    );
    fixture.record.routine = "routine_other";
    const changedFixture = join(scratch, "reach-loopback-only.json");
    writeFileSync(changedFixture, JSON.stringify(fixture));
    assert.match(
      verdictOn(copied(healthyRecord), changedFixture),
      /MAIA_BENCH_PRE_FORMAT_FIXTURE names a fixture whose record is not the pinned one from before format 2/u,
    );
  } finally {
    rmSync(scratch, { force: true, recursive: true });
  }
});

/** Every file under `folder` but installed packages, by path. @param {string} folder @returns {string[]} */
const filesUnder = (folder) =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory())
      return entry.name === "node_modules" ? [] : filesUnder(path);
    return entry.isFile() ? [path] : [];
  });

void test("no run reaches the fixture mode: only the verifier, its cases and this test name it", () => {
  const naming = [".github", "scripts"]
    .flatMap((folder) => filesUnder(join(root, folder)))
    .filter((path) => readFileSync(path, "utf8").includes(PRE_FORMAT_FIXTURE))
    .map((path) => path.slice(root.length + 1))
    .toSorted();
  assert.deepEqual(naming, [
    "scripts/benchmarks/networking/reach-loopback-only.test.mjs",
    "scripts/benchmarks/stories/cases/reach-loopback-only/fixture.mjs",
    "scripts/benchmarks/stories/verifiers/reach-loopback-only.mjs",
  ]);
});

void test("a failed run whose answer echoed a sent value saves no recording, and the value is in neither its record nor its reason", () => {
  const scratch = mkdtempSync(join(tmpdir(), "maia-reach-recording-"));
  try {
    const expected = join(scratch, "reach-loopback-only-run.json");
    writeFileSync(expected, JSON.stringify(echoingRecord()), { mode: 0o600 });
    const records = join(scratch, "records");
    const reason = recordedVerdict(scratch, {
      expected,
      fixture: COMMITTED_FIXTURE,
      records,
    });
    assert.match(
      reason,
      /the listener's answer to secret\.set\.confirm showed a value the run sent/u,
    );
    assert.deepEqual(readdirSync(records), []);
    assertNoEcho({ reason, record: readFileSync(expected, "utf8") });
  } finally {
    rmSync(scratch, { force: true, recursive: true });
  }
});

void test("a failed run of the story saves no recording, and a passing one saves its own", () => {
  const scratch = mkdtempSync(join(tmpdir(), "maia-reach-recording-"));
  try {
    const expected = join(scratch, "reach-loopback-only-run.json");
    const records = join(scratch, "records");
    const run = copied(healthyRecord);
    writeFileSync(expected, JSON.stringify(run), { mode: 0o600 });
    const verdict = () =>
      recordedVerdict(mkdtempSync(join(scratch, "run-")), {
        expected,
        fixture: COMMITTED_FIXTURE,
        records,
      }).trim();
    assert.equal(verdict(), "passed");
    assert.deepEqual(readdirSync(records), ["reach-loopback-only-1.json"]);
    writeFileSync(
      expected,
      JSON.stringify({ ...run, routine: "routine_other" }),
      { mode: 0o600 },
    );
    assert.notEqual(verdict(), "passed");
    assert.deepEqual(readdirSync(records), ["reach-loopback-only-1.json"]);
  } finally {
    rmSync(scratch, { force: true, recursive: true });
  }
});
