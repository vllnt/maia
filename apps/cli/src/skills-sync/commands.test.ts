import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";

import {
  skillsSyncConfirmParametersSchema,
  skillsSyncPreviewParametersSchema,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { LeafRunner } from "../command-tree/index.js";
import { type CliDependencyResolver, type CliIo, makeCli } from "../index.js";
import {
  absentNodeConnector,
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

import {
  runSkillsSyncApply,
  runSkillsSyncRollback,
  runSkillsSyncShow,
} from "./index.js";

void test("the leaves' own context type fits the CLI's context", () => {
  const runners: readonly LeafRunner[] = [
    runSkillsSyncApply,
    runSkillsSyncRollback,
    runSkillsSyncShow,
  ];
  assert.equal(runners.length, 3);
});

const WORKSPACE = "team";
const COMMIT = "d".repeat(40);
const VALID_UNTIL = "2026-11-19T10:00:30.000Z";
const digestOf = (character: string) => `sha256:${character.repeat(64)}`;

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;

const refused = (code: string): ScriptedAnswer => ({
  error: { code, message: `Refused: ${code}.`, retryable: false },
  ok: false,
});

type Behavior = {
  /** A local edit stands in the way of the set. */
  readonly conflict?: boolean;
  /** The Node refuses this request. */
  readonly failing?: "confirm" | "preview";
  /** Maia's own skills and each harness's copy, as a newer Node shows them. */
  readonly maiaSkills?: readonly unknown[];
  /** The recorded pin no longer matches its own digests. */
  readonly tampered?: boolean;
  /** The Node cannot tell whether its confirmation landed. */
  readonly unknown?: boolean;
};

/**
 * A Node that keeps what a real one keeps: a stack of pinned digests, one
 * receipt per confirmation, and its own proof, which no other Node accepts.
 */
const syncNode = (seed: string, behavior: Behavior = {}) => {
  const pins: string[] = [];
  const receipts: string[] = [];
  const requests: unknown[] = [];
  const proof = seed.toUpperCase().repeat(43);
  const inputDigest = seed.repeat(64);
  const conflicts = () => {
    if (behavior.tampered === true)
      return [{ name: "review", reason: "added" }];
    return behavior.conflict === true
      ? [{ name: "review", reason: "edited" }]
      : [];
  };
  const standing = () => {
    if (behavior.tampered === true) return "drift";
    return pins.length === 0 ? "unpinned" : "in_sync";
  };
  const show = (): ScriptedAnswer => ({
    ok: true,
    result: {
      method: "skills.sync.show",
      ...(behavior.maiaSkills === undefined
        ? {}
        : { maiaSkills: behavior.maiaSkills }),
      ...(pins.length === 0
        ? {}
        : {
            pin: {
              digest: pins.at(-1),
              skills: [],
              source: { commit: COMMIT },
            },
          }),
      revision: String(receipts.length),
      skills: [],
      state: standing(),
      tampered: behavior.tampered === true,
      workspace: WORKSPACE,
    },
  });
  const preview = (payload: unknown): ScriptedAnswer => {
    const parsed = skillsSyncPreviewParametersSchema.safeParse(
      field(payload, "parameters"),
    );
    if (!parsed.success) return refused("invalid_argument");
    const { change, commandId, workspace } = parsed.data;
    return {
      ok: true,
      result: {
        commandId,
        digest:
          change.kind === "apply"
            ? change.set.digest
            : (pins.at(-2) ?? digestOf("0")),
        inputDigest,
        kind: change.kind,
        method: "skills.sync.preview",
        plan: {
          changes:
            change.kind === "apply" ? [{ action: "add", name: "review" }] : [],
          conflicts: conflicts(),
          proposals: [],
        },
        proof,
        revision: String(receipts.length),
        validUntil: VALID_UNTIL,
        workspace,
      },
    };
  };
  const confirm = (payload: unknown): ScriptedAnswer => {
    const parsed = skillsSyncConfirmParametersSchema.safeParse(
      field(payload, "parameters"),
    );
    if (
      !parsed.success ||
      parsed.data.proof !== proof ||
      parsed.data.inputDigest !== inputDigest
    )
      return refused("invalid_argument");
    const { change, workspace } = parsed.data;
    const previousDigest = pins.at(-1);
    if (change.kind === "apply") pins.push(change.set.digest);
    else pins.pop();
    const receiptId = `receipt_${seed}_${String(receipts.length + 1)}`;
    receipts.push(receiptId);
    return {
      ok: true,
      result: {
        digest: pins.at(-1) ?? digestOf("0"),
        kind: change.kind,
        method: "skills.sync.confirm",
        ...(previousDigest === undefined ? {} : { previousDigest }),
        receiptId,
        replayed: false,
        revision: String(receipts.length),
        source: { commit: COMMIT },
        workspace,
      },
    };
  };
  const answer = (payload: unknown): ScriptedAnswer => {
    const method = field(payload, "method");
    if (method === `skills.sync.${String(behavior.failing)}`)
      return refused("resource_unavailable");
    if (method === "skills.sync.confirm" && behavior.unknown === true)
      return refused("outcome_unknown");
    if (method === "skills.sync.confirm") return confirm(payload);
    return method === "skills.sync.preview" ? preview(payload) : show();
  };
  return {
    methods: () => requests.map((request) => String(field(request, "method"))),
    pins,
    receipts,
    requests,
    transport: scriptedTransport(answer, requests),
  };
};

type Fleet = ReturnType<typeof fleet>;

/** Two Nodes, `alpha` and `beta`, reached by name as the CLI reaches registered Nodes. */
const fleet = (
  behaviors: { readonly alpha?: Behavior; readonly beta?: Behavior } = {},
) => {
  const alpha = syncNode("a", behaviors.alpha);
  const beta = syncNode("b", behaviors.beta);
  const resolverOf = (node: typeof alpha): CliDependencyResolver =>
    scriptedDependencies(scriptedConnector(scriptedConnection(node.transport)));
  const resolvers = new Map([
    ["alpha", resolverOf(alpha)],
    ["beta", resolverOf(beta)],
  ]);
  /** Each Node answers through its own scripted connector, never over a bridge. */
  const resolver: CliDependencyResolver = (profile, remote) =>
    (
      resolvers.get(remote?.name ?? "local") ??
      scriptedDependencies(absentNodeConnector)
    )(profile);
  const cli = makeCli(resolver);
  const run = async (argv: readonly string[], stdin?: string) => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const io: CliIo = {
      stderr: (text) => {
        stderr.push(text);
      },
      ...(stdin === undefined ? {} : { stdin: () => Effect.succeed(stdin) }),
      stdout: (text) => {
        stdout.push(text);
      },
    };
    const code = await Effect.runPromise(cli(argv, "0.0.0", io));
    return { code, stderr: stderr.join(""), stdout: stdout.join("") };
  };
  return { alpha, beta, run };
};

const setJson = (character: string): string =>
  JSON.stringify({
    digest: digestOf(character),
    skills: [
      {
        digest: digestOf("b"),
        files: [
          {
            content: "IyBza2lsbA==",
            digest: digestOf("a"),
            path: "SKILL.md",
          },
        ],
        name: "review",
      },
    ],
    source: { commit: COMMIT },
  });

const writeSets = async () => {
  const directory = await mkdtemp(join(tmpdir(), "maia-skills-sync-"));
  const paths = {
    one: join(directory, "one.json"),
    two: join(directory, "two.json"),
  };
  await writeFile(paths.one, setJson("1"));
  await writeFile(paths.two, setJson("2"));
  return paths;
};

const SETS = writeSets();

after(async () => {
  const { one } = await SETS;
  await rm(dirname(one), { force: true, recursive: true });
});

const apply = (set: string, id = "command_01") =>
  [
    "skills",
    "sync",
    "apply",
    "alpha",
    "beta",
    "--workspace",
    WORKSPACE,
    "--set",
    set,
    "--command-id",
    id,
  ] as const;

const ROLLBACK = [
  "skills",
  "sync",
  "rollback",
  "alpha",
  "beta",
  "--workspace",
  WORKSPACE,
  "--command-id",
  "command_03",
] as const;

const reportedSchema = Schema.Struct({
  error: Schema.optional(
    Schema.Struct({ code: Schema.String, message: Schema.String }),
  ),
  ok: Schema.Boolean,
  result: Schema.Struct({
    command: Schema.String,
    result: Schema.Struct({
      applied: Schema.optional(Schema.Boolean),
      commandId: Schema.optional(Schema.String),
      nodes: Schema.Array(
        Schema.Struct({
          node: Schema.String,
          outcome: Schema.String,
          reason: Schema.optional(Schema.String),
        }),
      ),
      ready: Schema.optional(Schema.Boolean),
    }),
  }),
});

const reported = (stdout: string) =>
  Schema.decodeUnknownSync(reportedSchema)(JSON.parse(stdout));

const outcomes = (stdout: string) =>
  reported(stdout).result.result.nodes.map(({ node, outcome }) => [
    node,
    outcome,
  ]);

/** What a preview asks one Node: its standing, then its plan. Both read. */
const READS = ["skills.sync.show", "skills.sync.preview"];

const withConfirms = (nodes: Fleet) =>
  [nodes.alpha, nodes.beta].map((node) =>
    node.methods().filter((method) => method === "skills.sync.confirm"),
  );

void test("show asks each named Node once and reads a tampered pin as drift", async () => {
  const nodes = fleet({ beta: { tampered: true } });
  const shown = await nodes.run([
    "skills",
    "sync",
    "show",
    "alpha",
    "beta",
    "--workspace",
    WORKSPACE,
  ]);
  assert.equal(shown.code, 0, shown.stderr);
  assert.deepEqual(nodes.alpha.methods(), ["skills.sync.show"]);
  assert.deepEqual(nodes.beta.methods(), ["skills.sync.show"]);
  assert.match(shown.stdout, /alpha +unpinned/u);
  assert.match(shown.stdout, /beta +drift \(pin tampered\)/u);
});

const MAIA_SKILLS = [
  {
    digest: digestOf("a"),
    harnesses: [
      {
        digest: digestOf("a"),
        id: "claude-code",
        state: "installed",
        version: 3,
      },
      { digest: digestOf("b"), id: "codex-cli", state: "outdated", version: 1 },
    ],
    name: "maia-worker",
    version: 3,
  },
  {
    digest: digestOf("c"),
    harnesses: [
      { digest: digestOf("d"), id: "claude-code", state: "edited" },
      { id: "codex-cli", state: "unreadable" },
    ],
    name: "maia-orchestration",
    version: 13,
  },
];

void test("show lists Maia's own skills in each harness of the Nodes that report them", async () => {
  const nodes = fleet({ alpha: { maiaSkills: MAIA_SKILLS } });
  const command = [
    "skills",
    "sync",
    "show",
    "alpha",
    "beta",
    "--workspace",
    WORKSPACE,
  ];
  const shown = await nodes.run(command);
  assert.equal(shown.code, 0, shown.stderr);
  assert.match(shown.stdout, /NODE +MAIA SKILL +VERSION +HARNESSES/u);
  assert.match(
    shown.stdout,
    /alpha +maia-worker +v3 +claude-code installed, codex-cli outdated v1\n/u,
  );
  assert.match(
    shown.stdout,
    /alpha +maia-orchestration +v13 +claude-code edited, codex-cli unreadable\n/u,
  );
  assert.doesNotMatch(shown.stdout, /beta +maia-/u);
  const json = await nodes.run(["--json", ...command]);
  assert.equal(json.code, 0, json.stderr);
  const nodesOf = field(
    field(field(JSON.parse(json.stdout), "result"), "result"),
    "nodes",
  );
  assert.ok(Array.isArray(nodesOf));
  assert.deepEqual(
    nodesOf.map((entry) => field(field(entry, "shown"), "maiaSkills")),
    [MAIA_SKILLS, undefined],
  );
});

void test("show prints no Maia skills table when no Node reports one", async () => {
  const shown = await fleet().run([
    "skills",
    "sync",
    "show",
    "alpha",
    "--workspace",
    WORKSPACE,
  ]);
  assert.equal(shown.code, 0, shown.stderr);
  assert.doesNotMatch(shown.stdout, /MAIA SKILL/u);
});

void test("apply --dry-run previews on every Node with the same command and writes nothing", async () => {
  const nodes = fleet();
  const { one } = await SETS;
  const preview = await nodes.run(["--json", ...apply(one), "--dry-run"]);
  assert.equal(preview.code, 0, preview.stderr);
  assert.equal(reported(preview.stdout).result.command, "skills.sync.preview");
  assert.equal(reported(preview.stdout).result.result.ready, true);
  assert.deepEqual(outcomes(preview.stdout), [
    ["alpha", "ready"],
    ["beta", "ready"],
  ]);
  assert.deepEqual(nodes.alpha.methods(), READS);
  assert.deepEqual(nodes.beta.methods(), READS);
  assert.deepEqual([nodes.alpha.receipts, nodes.beta.receipts], [[], []]);
});

const CONFIRM_STDIN = ["skills", "sync", "apply", "--confirm-stdin"] as const;

void test("--confirm-stdin applies the piped preview on every Node, each with its own proof, one receipt per Node", async () => {
  const nodes = fleet();
  const { one } = await SETS;
  const preview = await nodes.run(["--json", ...apply(one), "--dry-run"]);
  const applied = await nodes.run(
    ["--json", ...CONFIRM_STDIN, "--set", one],
    preview.stdout,
  );
  assert.equal(applied.code, 0, applied.stderr);
  assert.equal(reported(applied.stdout).result.command, "skills.sync.confirm");
  assert.equal(reported(applied.stdout).result.result.applied, true);
  assert.deepEqual(nodes.alpha.receipts, ["receipt_a_1"]);
  assert.deepEqual(nodes.beta.receipts, ["receipt_b_1"]);
  assert.deepEqual(
    [nodes.alpha.pins, nodes.beta.pins],
    [[digestOf("1")], [digestOf("1")]],
  );
});

void test("apply --yes previews and applies in one run", async () => {
  const nodes = fleet();
  const { one } = await SETS;
  const applied = await nodes.run([...apply(one), "--yes"]);
  assert.equal(applied.code, 0, applied.stderr);
  assert.match(applied.stdout, /alpha +applied +receipt receipt_a_1/u);
  assert.match(applied.stdout, /beta +applied +receipt receipt_b_1/u);
  assert.deepEqual(nodes.alpha.methods(), [...READS, "skills.sync.confirm"]);
});

void test("rollback returns every Node to the set it pinned before, with one receipt per Node", async () => {
  const nodes = fleet();
  const { one, two } = await SETS;
  await nodes.run([...apply(one), "--yes"]);
  await nodes.run([...apply(two, "command_02"), "--yes"]);
  assert.deepEqual(nodes.alpha.pins, [digestOf("1"), digestOf("2")]);
  const rolled = await nodes.run(["--json", ...ROLLBACK, "--yes"]);
  assert.equal(rolled.code, 0, rolled.stderr);
  assert.equal(reported(rolled.stdout).result.result.applied, true);
  assert.deepEqual(
    [nodes.alpha.pins, nodes.beta.pins],
    [[digestOf("1")], [digestOf("1")]],
  );
  assert.deepEqual(
    [nodes.alpha.receipts.length, nodes.beta.receipts.length],
    [3, 3],
  );
});

void test("a tampered pin is drift: the Node holds the fleet and nothing is applied", async () => {
  const nodes = fleet({ beta: { tampered: true } });
  const { one } = await SETS;
  const held = await nodes.run(["--json", ...apply(one), "--yes"]);
  assert.equal(held.code, 1);
  const { error, ok, result } = reported(held.stdout);
  assert.equal(ok, false);
  assert.equal(error?.code, "configuration_conflict");
  assert.match(error?.message ?? "", /Node beta/u);
  assert.equal(result.result.applied, false);
  assert.deepEqual(
    result.result.nodes.map(({ node, outcome, reason }) => [
      node,
      outcome,
      reason,
    ]),
    [
      ["alpha", "held", "fleet_held"],
      ["beta", "held", "conflict"],
    ],
  );
  assert.deepEqual(withConfirms(nodes), [[], []]);
  assert.deepEqual([nodes.alpha.pins, nodes.beta.pins], [[], []]);
});

void test("local edits on two Nodes show a conflict on each and nothing is applied", async () => {
  const nodes = fleet({ alpha: { conflict: true }, beta: { conflict: true } });
  const { one } = await SETS;
  const previewed = await nodes.run(["--json", ...apply(one), "--dry-run"]);
  assert.equal(previewed.code, 1);
  assert.equal(reported(previewed.stdout).ok, false);
  assert.equal(reported(previewed.stdout).result.result.ready, false);
  assert.deepEqual(outcomes(previewed.stdout), [
    ["alpha", "conflict"],
    ["beta", "conflict"],
  ]);
  const text = await nodes.run([...apply(one), "--yes"]);
  assert.equal(text.code, 1);
  assert.match(text.stdout, /Nothing was applied\./u);
  assert.match(
    text.stdout,
    /maia skills sync show alpha beta --workspace team/u,
  );
  assert.deepEqual(withConfirms(nodes), [[], []]);
  assert.deepEqual([nodes.alpha.receipts, nodes.beta.receipts], [[], []]);
});

void test("a forged ready flag on a piped preview cannot apply a fleet with a conflict", async () => {
  const nodes = fleet({ beta: { conflict: true } });
  const { one } = await SETS;
  const preview = await nodes.run(["--json", ...apply(one), "--dry-run"]);
  const forged = preview.stdout.replace(/"ready":\s*false/u, '"ready":true');
  assert.notEqual(forged, preview.stdout);
  const held = await nodes.run(
    ["--json", ...CONFIRM_STDIN, "--set", one],
    forged,
  );
  assert.equal(held.code, 1);
  assert.equal(reported(held.stdout).result.result.applied, false);
  assert.deepEqual(withConfirms(nodes), [[], []]);
});

void test("a piped preview of another set is refused before any Node is asked to confirm", async () => {
  const nodes = fleet();
  const { one, two } = await SETS;
  const preview = await nodes.run(["--json", ...apply(one), "--dry-run"]);
  const refused = await nodes.run(
    ["--json", ...CONFIRM_STDIN, "--set", two],
    preview.stdout,
  );
  assert.equal(refused.code, 64);
  assert.match(refused.stderr, /another change/u);
  assert.deepEqual(withConfirms(nodes), [[], []]);
});

void test("a Node that refuses its preview fails by name and holds the other Node", async () => {
  const nodes = fleet({ beta: { failing: "preview" } });
  const { one } = await SETS;
  const held = await nodes.run(["--json", ...apply(one), "--yes"]);
  assert.equal(held.code, 1);
  const { error, result } = reported(held.stdout);
  assert.equal(error?.code, "resource_unavailable");
  assert.deepEqual(
    result.result.nodes.map(({ node, outcome, reason }) => [
      node,
      outcome,
      reason,
    ]),
    [
      ["alpha", "held", "fleet_held"],
      ["beta", "held", "preview_failed"],
    ],
  );
  assert.deepEqual(withConfirms(nodes), [[], []]);
  const text = await nodes.run([...apply(one), "--dry-run"]);
  assert.match(text.stdout, /Next: maia --node beta status/u);
});

const usageCases: readonly (readonly [string, readonly string[], RegExp])[] = [
  [
    "--node",
    [
      "--node",
      "alpha",
      "skills",
      "sync",
      "show",
      "beta",
      "--workspace",
      WORKSPACE,
    ],
    /'--node' does not apply/u,
  ],
  [
    "--node on apply",
    [
      "--node",
      "alpha",
      "skills",
      "sync",
      "apply",
      "beta",
      "--workspace",
      WORKSPACE,
      "--set",
      "set.json",
      "--dry-run",
    ],
    /'--node' does not apply/u,
  ],
  [
    "--node on rollback",
    [
      "--node",
      "alpha",
      "skills",
      "sync",
      "rollback",
      "beta",
      "--workspace",
      WORKSPACE,
      "--yes",
    ],
    /'--node' does not apply/u,
  ],
  [
    "no Node",
    ["skills", "sync", "show", "--workspace", WORKSPACE],
    /Name one to 16 Nodes/u,
  ],
  [
    "no Workspace",
    ["skills", "sync", "show", "alpha"],
    /'--workspace' is required/u,
  ],
  [
    "no set",
    ["skills", "sync", "apply", "alpha", "--workspace", WORKSPACE, "--yes"],
    /'--set' is required/u,
  ],
  [
    "a repeated Node",
    ["skills", "sync", "show", "alpha", "alpha", "--workspace", WORKSPACE],
    /named twice/u,
  ],
  [
    "too many Nodes",
    [
      "skills",
      "sync",
      "show",
      ...Array.from(
        { length: 17 },
        (_unused, index) => `node-${String(index)}`,
      ),
      "--workspace",
      WORKSPACE,
    ],
    /Name one to 16 Nodes/u,
  ],
  [
    "a Node name that is no slug",
    ["skills", "sync", "show", "Alpha", "--workspace", WORKSPACE],
    /A Node name is lowercase/u,
  ],
];

void test("a bad call is a usage error and asks no Node anything", async () => {
  const nodes = fleet();
  const results = await Promise.all(
    usageCases.map(async ([label, argv, message]) => {
      const { code, stderr } = await nodes.run(argv);
      return [label, code, message.test(stderr)];
    }),
  );
  assert.deepEqual(
    results,
    usageCases.map(([label]) => [label, 64, true]),
  );
  assert.deepEqual([nodes.alpha.methods(), nodes.beta.methods()], [[], []]);
});

void test("--confirm-stdin takes the Nodes and Workspace from the preview, so it refuses them", async () => {
  const nodes = fleet();
  const { one } = await SETS;
  const preview = await nodes.run(["--json", ...apply(one), "--dry-run"]);
  const refused = await nodes.run(
    [...apply(one), "--confirm-stdin"],
    preview.stdout,
  );
  assert.equal(refused.code, 64);
  assert.match(refused.stderr, /belong to the preview/u);
  assert.deepEqual(withConfirms(nodes), [[], []]);
});

void test("a confirmation whose outcome is unknown names the Node and the command that reads its receipt", async () => {
  const nodes = fleet({ beta: { unknown: true } });
  const { one } = await SETS;
  const applied = await nodes.run([...apply(one), "--yes"]);
  assert.equal(applied.code, 1);
  assert.match(applied.stdout, /alpha +applied/u);
  assert.match(applied.stdout, /beta +failed +outcome_unknown/u);
  assert.match(
    applied.stdout,
    /Next: maia --node beta receipt show command_01, because the outcome on beta is unknown\./u,
  );
  const json = await nodes.run([
    "--json",
    ...apply(one, "command_02"),
    "--yes",
  ]);
  assert.equal(reported(json.stdout).error?.code, "outcome_unknown");
});
