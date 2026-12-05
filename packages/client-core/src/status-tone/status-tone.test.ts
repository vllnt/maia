import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { DetectedExecutor } from "@maiaos/sdk";

import {
  APPROVAL_STATUS_TONE,
  CONNECTION_STATE_TONE,
  detectedReadinessOf,
  EXECUTOR_AUTH_TONE,
  EXECUTOR_READINESS,
  type ExecutorFacts,
  executorReadinessOf,
  INBOX_STATE_TONE,
  INSTALLED_HARNESS_TONE,
  INTERACTION_STATUS_TONE,
  NODE_LIFECYCLE_TONE,
  NODE_UPDATE_OUTCOME_TONE,
  REMOTE_NODE_STATE_TONE,
  ROUTINE_STATE_TONE,
  SESSION_ATTENTION,
  SESSION_STATE_TONE,
  SESSION_STATUS_TONE,
  SESSION_TURN_STATUS_TONE,
  type SessionAttention,
  sessionToneOf,
  STATUS_TONES,
  TURN_STATE_TONE,
} from "./index.js";

/** The repository root: the first folder up that holds the workspace file. */
const rootOf = (from: string): string => {
  if (existsSync(join(from, "pnpm-workspace.yaml"))) return from;
  if (from === dirname(from))
    return assert.fail("no pnpm-workspace.yaml above the test");
  return rootOf(dirname(from));
};

const PROTOCOL = join(
  rootOf(dirname(fileURLToPath(import.meta.url))),
  "packages/protocol/src",
);

const quoted = (block: string): readonly string[] =>
  [...block.matchAll(/"([^"]+)"/gu)].map(([, value]) => value ?? "");

/** The literals of `Schema.Literals([...])` right after `anchor` in a protocol source. */
const literalsAfter = (file: string, anchor: string): readonly string[] => {
  const source = readFileSync(join(PROTOCOL, file), "utf8");
  const start = source.indexOf(anchor);
  assert.notEqual(start, -1, `${anchor} is in ${file}`);
  const block = /Schema\.Literals\(\[([^\]]*)\]\)/u.exec(source.slice(start));
  assert.ok(block?.[1] !== undefined, `${anchor} declares its literals`);
  return quoted(block[1]);
};

/** Every `status: Schema.Literal("...")` of a protocol source. */
const statusLiteralsIn = (file: string): readonly string[] => [
  ...new Set(
    [
      ...readFileSync(join(PROTOCOL, file), "utf8").matchAll(
        /status: Schema\.Literal\("([^"]+)"\)/gu,
      ),
    ].map(([, value]) => value ?? ""),
  ),
];

/** Each tone map beside the protocol literals it must cover, read where the protocol declares them. */
const MAPS: readonly (readonly [
  string,
  Readonly<Record<string, string>>,
  () => readonly string[],
])[] = [
  [
    "Session state",
    SESSION_STATE_TONE,
    () =>
      literalsAfter("session/effect-schema.ts", "sessionStateEffectSchema ="),
  ],
  [
    "Session status",
    SESSION_STATUS_TONE,
    () =>
      literalsAfter(
        "event/session-activity-effect-schema.ts",
        "sessionStatusEffectSchema =",
      ),
  ],
  [
    "turn state",
    TURN_STATE_TONE,
    () => literalsAfter("turn/effect-schema.ts", "turnStateEffectSchema ="),
  ],
  [
    "Session turn status",
    SESSION_TURN_STATUS_TONE,
    () =>
      literalsAfter(
        "session-stream/effect-schema.ts",
        "sessionTurnStatusEffectSchema =",
      ),
  ],
  [
    "approval status",
    APPROVAL_STATUS_TONE,
    () =>
      literalsAfter(
        "approval/request-effect-schema.ts",
        "approvalStatusEffectSchema =",
      ),
  ],
  [
    "interaction status",
    INTERACTION_STATUS_TONE,
    () =>
      literalsAfter(
        "interaction/request-effect-schema.ts",
        "interactionLifecycleStatusEffectSchema =",
      ),
  ],
  [
    "Inbox state",
    INBOX_STATE_TONE,
    () => literalsAfter("inbox/effect-schema.ts", "stateEffectSchema ="),
  ],
  [
    "Routine state",
    ROUTINE_STATE_TONE,
    () =>
      literalsAfter("routine/effect-schema.ts", "routineStateEffectSchema ="),
  ],
  [
    "Connection state",
    CONNECTION_STATE_TONE,
    () =>
      literalsAfter(
        "connection/request-effect-schema.ts",
        "connectionStateEffectSchema =",
      ),
  ],
  [
    "executor auth",
    EXECUTOR_AUTH_TONE,
    () =>
      literalsAfter("connection/system-effect-schema.ts", "authEffectSchema ="),
  ],
  [
    "installed harness status",
    INSTALLED_HARNESS_TONE,
    () => statusLiteralsIn("harness/installed/effect-schema.ts"),
  ],
  [
    "Node lifecycle",
    NODE_LIFECYCLE_TONE,
    () =>
      literalsAfter(
        "local-node/effect-schema.ts",
        "localNodeLifecycleEffectSchema =",
      ),
  ],
  [
    "remote Node state",
    REMOTE_NODE_STATE_TONE,
    () =>
      literalsAfter(
        "remote-node/result-effect-schema.ts",
        "schemaVersion: Schema.Literal(REMOTE_NODE_SCHEMA_VERSION),\n  state:",
      ),
  ],
  [
    "Node update outcome",
    NODE_UPDATE_OUTCOME_TONE,
    () => literalsAfter("node-update/effect-schema.ts", "outcome:"),
  ],
];

MAPS.forEach(([name, tones, literals]) => {
  void test(`every ${name} of the protocol has exactly one tone`, () => {
    assert.deepEqual(Object.keys(tones).toSorted(), [...literals()].toSorted());
    const known = new Set<string>(STATUS_TONES);
    assert.deepEqual(
      Object.values(tones).filter((tone) => !known.has(tone)),
      [],
    );
  });
});

void test("every Session attention flag of the protocol has a tone and a reason", () => {
  const source = readFileSync(join(PROTOCOL, "session/policy.ts"), "utf8");
  const block = /SESSION_ATTENTION_VALUES = \[([^\]]*)\]/u.exec(source)?.[1];
  assert.ok(block !== undefined, "session/policy.ts declares the flags");
  assert.deepEqual(
    Object.keys(SESSION_ATTENTION).toSorted(),
    [...quoted(block)].toSorted(),
  );
});

void test("a Session that needs the person is yellow with a reason, a failure included", () => {
  const failed = { state: "failed", status: "error" } as const;
  assert.deepEqual(sessionToneOf({ session: failed }), { tone: "broken" });
  assert.deepEqual(sessionToneOf({ attention: "failed", session: failed }), {
    reason: "Needs help after a failure",
    tone: "needs-you",
  });
  const waiting: readonly SessionAttention[] = [
    "approval_pending",
    "question",
    "failed",
    "turn_failed",
    "stalled",
  ];
  assert.deepEqual(
    waiting.map((attention) => SESSION_ATTENTION[attention].tone),
    waiting.map(() => "needs-you"),
  );
  assert.deepEqual(
    sessionToneOf({ session: { state: "running", status: undefined } }),
    { tone: "busy" },
  );
});

void test("the other harness CLIs stay gray: Maia runs no Session on them yet", () => {
  assert.deepEqual(
    new Set(Object.values(INSTALLED_HARNESS_TONE)),
    new Set(["off"]),
  );
});

const READY: ExecutorFacts = {
  account: { usable: true },
  approved: true,
  customEndpoint: false,
  installed: true,
};

void test("a CLI's readiness names the most blocking fact first", () => {
  const cases: readonly (readonly [ExecutorFacts, string])[] = [
    [{ ...READY, installed: false }, "not-installed"],
    [{ ...READY, approved: false, unavailable: true }, "not-approved"],
    [{ ...READY, unavailable: true }, "cannot-start"],
    [
      { approved: true, customEndpoint: true, installed: true },
      "custom-endpoint",
    ],
    [{ approved: true, customEndpoint: false, installed: true }, "no-account"],
    [{ ...READY, signedOut: true }, "signed-out"],
    [
      {
        approved: true,
        customEndpoint: false,
        installed: true,
        signedOut: true,
      },
      "signed-out",
    ],
    [{ ...READY, account: { usable: false } }, "account-off"],
    [{ ...READY, updateAvailable: true }, "update-available"],
    [READY, "ready"],
  ];
  assert.deepEqual(
    cases.map(([facts]) => executorReadinessOf(facts)),
    cases.map(([, readiness]) => readiness),
  );
});

void test("ready alone is green; a missing or signed-out CLI is red, an update yellow", () => {
  const green = Object.entries(EXECUTOR_READINESS)
    .filter(([, { tone }]) => tone === "ok")
    .map(([readiness]) => readiness);
  assert.deepEqual(green, ["ready"]);
  assert.equal(EXECUTOR_READINESS["not-installed"].tone, "broken");
  assert.equal(EXECUTOR_READINESS["signed-out"].tone, "broken");
  assert.equal(EXECUTOR_READINESS["update-available"].tone, "needs-you");
});

const FOUND: DetectedExecutor = {
  auth: "vendor-login",
  binary: { found: true, onNodePath: true, path: "/usr/local/bin/claude" },
  executableApproved: true,
  executor: "claude-code",
};

void test("a detected CLI reads signed out from its own status or its account's refused read", () => {
  const cases: readonly (readonly [
    Parameters<typeof detectedReadinessOf>,
    string,
  ])[] = [
    [[FOUND, { usable: true }], "ready"],
    [[{ ...FOUND, auth: "none" }, { usable: true }], "signed-out"],
    [[{ ...FOUND, auth: "none" }], "signed-out"],
    [[FOUND, { signedOut: true, usable: true }], "signed-out"],
    [
      [{ ...FOUND, binary: { ...FOUND.binary, found: false } }],
      "not-installed",
    ],
    [
      [
        {
          ...FOUND,
          upkeep: {
            approved: { launchable: "yes" },
            policy: "notify",
            proposal: {
              command: "maia connection update claude-code",
              kind: "update-available",
            },
          },
        },
        { usable: true },
      ],
      "update-available",
    ],
  ];
  assert.deepEqual(
    cases.map(([input]) => detectedReadinessOf(...input)),
    cases.map(([, readiness]) => readiness),
  );
});
