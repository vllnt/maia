import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { visibleWidth } from "@earendil-works/pi-tui";
import {
  type AttentionReason,
  type CockpitState,
  combineCockpits,
  DEFAULT_PORTFOLIO_LIMITS,
  deriveAttention,
  emptyPortfolioIndex,
  MAX_ATTENTION_ITEMS,
  type SessionRuntime,
} from "@maiaos/client-core/cockpit";
import {
  type NodeEntry,
  type NodeHealth,
  remoteNodeEntry,
} from "@maiaos/client-core/node-registry";
import type { Routine, Session } from "@maiaos/sdk";

import { FORGED, leaksForged } from "../../testing/fixtures/index.js";
import type { ScreenSize } from "../terminal/index.js";

import { type TreeInput, treeRows } from "./model.js";
import { renderTree } from "./tree.js";

const NOW = Date.parse("2026-10-24T12:00:00.000Z");
const ago = (minutes: number): string =>
  new Date(NOW - minutes * 60_000).toISOString();

type Holding = {
  readonly attention?: readonly (readonly [string, AttentionReason])[];
  readonly health?: NodeHealth;
  readonly lastFailure?: string;
  readonly node: NodeEntry;
  readonly partial?: boolean;
  readonly routines?: readonly Routine[];
  readonly runtimes?: readonly (readonly [string, SessionRuntime])[];
  readonly sessions?: readonly Session[];
  /** The Node's own cockpit: its latest whole-Node read failed. */
  readonly stale?: boolean;
  /** Workspaces and the Projects in each, as `[id, name]` pairs. */
  readonly workspaces?: readonly (readonly [
    id: string,
    name: string,
    projects: readonly (readonly [id: string, name: string])[],
  ])[];
};

/** One Node's cockpit state, the shape its own cockpit publishes. */
const cockpitOf = (holding: Holding): CockpitState => {
  const workspaces = holding.workspaces ?? [];
  const sessions = holding.sessions ?? [];
  const index = {
    ...emptyPortfolioIndex(holding.node.nodeId),
    attention: new Map(holding.attention),
    projects: new Map(
      workspaces.flatMap(([workspaceId, , projects]) =>
        projects.map(
          ([id, name]) =>
            [
              id,
              { id, name, revision: "1", workspaceIds: [workspaceId] },
            ] as const,
        ),
      ),
    ),
    sessions: new Map(sessions.map((session) => [session.id, session])),
    workspaces: new Map(
      workspaces.map(([id, name, projects]) => [
        id,
        {
          id,
          name,
          projectIds: projects.map(([projectId]) => projectId),
          revision: "1",
        },
      ]),
    ),
  };
  return {
    attention: deriveAttention(index.sessions.values(), index.attention),
    index,
    partial: holding.partial ?? false,
    runtimeCoverage: "complete",
    runtimes: new Map(holding.runtimes),
    stale: holding.stale ?? false,
    status: "ready",
    version: 1,
  };
};

/** The Tree's input over these Nodes, combined by client-core as the dashboard does. */
const inputOf = (
  holdings: readonly Holding[],
  rest: Partial<Pick<TreeInput, "accounts" | "profile">> = {},
): TreeInput => ({
  nodes: holdings.map(
    ({
      health = "ready",
      lastFailure,
      node,
      partial = false,
      stale = false,
    }) => ({
      ...node,
      health,
      ...(lastFailure === undefined ? {} : { lastFailure }),
      partial,
      stale,
    }),
  ),
  now: NOW,
  profile: "work",
  routines: holdings.flatMap(({ routines = [] }) => routines),
  state: combineCockpits(
    holdings.map((holding) => ({
      node: holding.node,
      state: cockpitOf(holding),
    })),
  ),
  ...rest,
});

/** A Session of Project `p` unless `fields` names another, changed `minutes` ago. */
const session = (
  id: string,
  minutes: number,
  fields: Partial<
    Pick<Session, "executor" | "projectId" | "state" | "title">
  > = {},
): Session => ({
  createdAt: ago(minutes + 60),
  id,
  projectId: "p",
  revision: "1",
  schemaVersion: 4,
  state: "running",
  updatedAt: ago(minutes),
  workspaceId: "workspace",
  workspaceRevision: "1",
  ...fields,
});

const routine = (
  id: string,
  state: Routine["state"],
  {
    minutes = 1,
    name = id,
    projectId = "p",
  }: { minutes?: number; name?: string; projectId?: string } = {},
): Routine => ({
  confirmedBy: "principal_owner",
  createdAt: ago(minutes + 60),
  id,
  name,
  ...(state === "active" ? { nextFireAt: ago(-60) } : {}),
  revision: "1",
  schedule: { expression: "0 9 * * *", timezone: "UTC" },
  schemaVersion: "maia.routine/v1",
  state,
  template: { executor: "claude-code", projectId, prompt: "Triage the night." },
  updatedAt: ago(minutes),
});

const runtime = (
  health: SessionRuntime["health"],
  turn: boolean,
): SessionRuntime => ({
  activity: { declinedRequests: 0, eventCount: 1, idleMilliseconds: 0 },
  health,
  runtime: "claude-code",
  runtimeThreadId: "thread_one",
  startedAt: ago(60),
  ...(turn
    ? {
        turn: {
          elapsedMilliseconds: 1000,
          runtimeTurnId: "runtime_turn_one",
          startedAt: ago(1),
          turnId: "turn_one",
        },
      }
    : {}),
});

/** A Node named `name` holding one Workspace, one Project, one running Session and one active Routine. */
const holderNamed = (
  name: string,
  rest: Omit<Holding, "node"> = {},
): Holding => ({
  node: remoteNodeEntry({ host: `${name}.example`, name }),
  routines: [routine(`routine_${name}`, "active", { projectId: `p_${name}` })],
  sessions: [session(`s_${name}`, 1, { projectId: `p_${name}` })],
  workspaces: [[`w_${name}`, name, [[`p_${name}`, name]]]],
  ...rest,
});

const VPS01 = remoteNodeEntry({ host: "vps01.example", name: "vps01" });
const VPS03 = remoteNodeEntry({ host: "vps03.example", name: "vps03" });

/** The example of the plan's Tree mockup without Agents (D1b): one Node up, one down. */
const example = inputOf(
  [
    {
      attention: [
        ["session_415", "approval_pending"],
        ["session_412", "settled_unreviewed"],
        ["session_report", "failed"],
      ],
      node: VPS01,
      routines: [
        routine("routine_nightly", "paused", {
          minutes: 2880,
          name: "nightly triage",
          projectId: "project_api",
        }),
      ],
      runtimes: [
        ["session_412", runtime("idle", false)],
        ["session_login", runtime("working", true)],
      ],
      sessions: [
        session("session_415", 4, {
          executor: {
            connectionId: "connection_claude_2",
            effort: "high",
            kind: "claude-code",
            model: "claude-opus-5-5",
          },
          projectId: "project_api",
          title: "#415 flaky upload",
        }),
        session("session_412", 7, {
          executor: {
            connectionId: "connection_claude_1",
            effort: "high",
            kind: "claude-code",
            model: "claude-opus-5-5",
          },
          projectId: "project_api",
          title: "#412 retry clock",
        }),
        session("session_login", 2, {
          executor: {
            connectionId: "connection_claude_1",
            kind: "claude-code",
          },
          projectId: "project_api",
          title: "fix login copy",
        }),
        session("session_long", 30, {
          executor: {
            connectionId: "connection_unnamed",
            effort: "xhigh",
            kind: "codex-cli",
            model: "gpt-5.5",
          },
          projectId: "project_api",
          state: "idle",
          title: "a title long enough to be clipped in the NAME column",
        }),
        session("session_report", 180, {
          executor: {
            connectionId: "connection_codex_1",
            effort: "xhigh",
            kind: "codex-cli",
            model: "gpt-5.5",
          },
          projectId: "project_funnel",
          state: "failed",
          title: "nightly report",
        }),
      ],
      workspaces: [
        [
          "workspace_platform",
          "platform",
          [
            ["project_api", "api"],
            ["project_docs", "docs"],
          ],
        ],
        ["workspace_growth", "growth", [["project_funnel", "funnel"]]],
      ],
    },
    {
      health: "unreachable",
      lastFailure: "ssh",
      node: VPS03,
      sessions: [
        session("session_preview", 9, {
          executor: {
            connectionId: "connection_claude_1",
            kind: "claude-code",
          },
          projectId: "project_web",
          title: "deploy preview",
        }),
      ],
      stale: true,
      workspaces: [["workspace_edge", "edge", [["project_web", "web"]]]],
    },
  ],
  {
    accounts: new Map([
      ["connection_claude_1", "claude-1"],
      ["connection_claude_2", "claude-2"],
      ["connection_codex_1", "codex-1"],
    ]),
  },
);

const CODER = "\u{1F469}\u200D\u{1F4BB}";
const WIDE = `日本語のワークスペース名と${CODER}🚀`;
const LONG = "x".repeat(300);

/** Wide, long and hostile text in every Node-supplied string, and a down Node with a long reason. */
const hostile = inputOf(
  [
    {
      attention: [["session_wide", "question"]],
      node: { ...VPS01, hostLabel: `${WIDE}${FORGED}` },
      routines: [
        routine("routine_wide", "active", {
          name: `${WIDE}${FORGED}`,
          projectId: "project_wide",
        }),
      ],
      sessions: [
        session("session_wide", 1, {
          executor: {
            connectionId: "connection_wide",
            effort: "low",
            kind: "codex-cli",
            model: `${WIDE}${FORGED}`,
          },
          projectId: "project_wide",
          title: `${WIDE}${FORGED}`,
        }),
        session("session_long", 3, { projectId: "project_long", title: LONG }),
      ],
      workspaces: [
        [
          "workspace_wide",
          `${FORGED}${WIDE}`,
          [
            ["project_wide", `${WIDE}${LONG}`],
            ["project_long", FORGED],
          ],
        ],
      ],
    },
    {
      health: "unreachable",
      lastFailure: `${FORGED}${WIDE}${LONG}`,
      node: remoteNodeEntry({ host: "vps.example", name: `${LONG}${FORGED}` }),
    },
  ],
  {
    accounts: new Map([["connection_wide", `${WIDE}${FORGED}`]]),
    profile: `${FORGED}${WIDE}${LONG}`,
  },
);

const SIZES: readonly ScreenSize[] = [
  { columns: 80, rows: 24 },
  { columns: 81, rows: 25 },
  { columns: 100, rows: 30 },
  { columns: 132, rows: 43 },
  { columns: 240, rows: 60 },
];
const SMALLEST: ScreenSize = { columns: 80, rows: 24 };

const plain = (input: TreeInput, size: ScreenSize): readonly string[] =>
  renderTree(input, size, { color: false, width: visibleWidth });

const colored = (input: TreeInput, size: ScreenSize): readonly string[] =>
  renderTree(input, size, { color: true, width: visibleWidth });

/** The text a line shows between two terminal columns, read grapheme by grapheme. */
const between = (line: string, from: number, to: number): string =>
  Array.from(
    new Intl.Segmenter().segment(line),
    ({ segment }) => segment,
  ).reduce(
    ({ column, text }, segment) => ({
      column: column + visibleWidth(segment),
      text: column >= from && column < to ? `${text}${segment}` : text,
    }),
    { column: 0, text: "" },
  ).text;

const ESC = "\u001B";
const sgr = (parameters: string): string => `${ESC}[${parameters}m`;
const RESET = sgr("0");
const BOLD_RED = sgr("1;31");
const YELLOW = sgr("33");

/** A colored line without the Tree's three SGR codes. */
const uncolored = (line: string): string =>
  [RESET, BOLD_RED, YELLOW].reduce(
    (text, code) => text.replaceAll(code, ""),
    line,
  );

/** The lines as one text; `cell()` keeps zero-width joiners so emoji sequences stay whole. */
const shown = (lines: readonly string[]): string =>
  lines.join("\n").replaceAll("\u200D", "");

const statusOf = (holdings: readonly Holding[]): string | undefined =>
  plain(inputOf(holdings), SMALLEST)[0];

/** One Node with an approval and a running Session, plus `rest`. */
const approvalNode = (rest: Omit<Holding, "node"> = {}): Holding => ({
  attention: [["s_appr", "approval_pending"]],
  node: VPS01,
  sessions: [session("s_appr", 1), session("s_run", 2)],
  workspaces: [["w", "w", [["p", "p"]]]],
  ...rest,
});

const CODE = /^(?:APPR|ASK |FAIL|STAL|DONE|RUN |IDLE|HOLD|OFF | {4})[ ?] $/u;
/** AGE right-aligned in its 4 columns, at most 3 characters, so its first column is the gap after ACCT. */
const AGE = /^ +(?:-|<1m|\d{1,2}[mhdwy])$/u;

void test("draws the plan's Tree at 80x24 as the golden fixture shows", () => {
  const golden = readFileSync(
    new URL(
      "../../../src/dashboard/testing/fixtures/tree-80x24.txt",
      import.meta.url,
    ),
    "utf8",
  );
  assert.deepEqual(plain(example, SMALLEST), golden.split("\n").slice(0, -1));
});

void test("no line is wider than the terminal and no more lines than its rows, with wide, long and hostile text", () => {
  [example, hostile].forEach((input) => {
    SIZES.forEach((size) => {
      [plain(input, size), colored(input, size)].forEach((lines) => {
        assert.ok(lines.length <= size.rows);
        lines.forEach((line) => {
          assert.ok(visibleWidth(line) <= size.columns, line);
        });
      });
    });
  });
});

void test("keeps every column at a fixed position and gives the extra width to NAME", () => {
  [example, hostile].forEach((input) => {
    SIZES.forEach((size) => {
      const { columns } = size;
      const [, header = "", ...body] = plain(input, size);
      const state = columns - 55;
      assert.equal(between(header, 0, state), "NAME".padEnd(state));
      assert.equal(
        between(header, state, columns),
        "STATE HARN   MODEL           EFF     NODE  ACCT     AGE",
      );
      body.forEach((line) => {
        assert.equal(visibleWidth(line), columns, line);
        assert.match(between(line, state, state + 6), CODE);
        assert.match(between(line, columns - 4, columns), AGE);
        [
          state,
          state + 6,
          state + 13,
          state + 29,
          state + 37,
          state + 43,
        ].forEach((start) => {
          assert.equal(between(line, start - 1, start), " ", line);
        });
      });
    });
  });
});

void test("names each Session's condition with the plan's state codes", () => {
  const cases: readonly (readonly [
    code: string,
    Session,
    AttentionReason?,
    SessionRuntime?,
  ])[] = [
    ["APPR", session("approval", 1), "approval_pending"],
    ["ASK", session("question", 1), "question"],
    ["FAIL", session("failed", 1, { state: "failed" }), "failed"],
    ["FAIL", session("turn_failed", 1), "turn_failed"],
    ["STAL", session("stalled", 1), "stalled", runtime("stalled", true)],
    [
      "DONE",
      session("settled", 1),
      "settled_unreviewed",
      runtime("idle", false),
    ],
    ["APPR", session("waiting", 1, { state: "waiting-approval" })],
    ["FAIL", session("failed_quiet", 1, { state: "failed" })],
    ["RUN", session("working", 1), undefined, runtime("working", true)],
    ["RUN", session("unobserved", 1)],
    ["RUN", session("starting", 1, { state: "starting" })],
    ["RUN", session("stopping", 1, { state: "stopping" })],
    ["IDLE", session("finished", 1), undefined, runtime("idle", false)],
    ["IDLE", session("idle", 1, { state: "idle" })],
    ["IDLE", session("stopped", 1, { state: "stopped" })],
  ];
  const rows = treeRows(
    inputOf([
      {
        attention: cases.flatMap(([, { id }, reason]) =>
          reason === undefined ? [] : [[id, reason] as const],
        ),
        node: VPS01,
        routines: [
          routine("routine_paused", "paused"),
          routine("routine_active", "active"),
          routine("routine_disabled", "disabled"),
        ],
        runtimes: cases.flatMap(([, { id }, , live]) =>
          live === undefined ? [] : [[id, live] as const],
        ),
        sessions: cases.map(([, value]) => value),
        workspaces: [["w", "w", [["p", "p"]]]],
      },
    ]),
  );
  const codes = new Map(rows.map(({ code, id }) => [id, code]));
  cases.forEach(([code, { id }]) => {
    assert.equal(codes.get(id), code, id);
  });
  assert.equal(codes.get("routine_paused"), "HOLD");
  assert.equal(codes.get("routine_active"), "IDLE");
  assert.equal(codes.get("routine_disabled"), "OFF");
});

void test("orders siblings worst first, then by the latest change, and a group takes its worst child's code and AGE", () => {
  const rows = treeRows(
    inputOf([
      {
        attention: [
          ["s_done", "settled_unreviewed"],
          ["s_fail", "turn_failed"],
          ["s_ask", "question"],
          ["s_appr_old", "approval_pending"],
          ["s_appr_new", "approval_pending"],
          ["s_stal", "stalled"],
        ],
        node: VPS01,
        routines: [routine("routine_held", "paused", { projectId: "p_busy" })],
        sessions: [
          session("s_idle", 1, { projectId: "p_busy", state: "idle" }),
          session("s_run", 2, { projectId: "p_busy" }),
          session("s_done", 3, { projectId: "p_busy" }),
          session("s_fail", 4, { projectId: "p_busy" }),
          session("s_ask", 5, { projectId: "p_busy" }),
          session("s_appr_old", 50, { projectId: "p_busy" }),
          session("s_appr_new", 6, { projectId: "p_busy" }),
          session("s_stal", 7, { projectId: "p_busy" }),
          session("s_calm", 8, { projectId: "p_calm" }),
        ],
        workspaces: [
          [
            "w_calm",
            "calm",
            [
              ["p_calm", "calm"],
              ["p_empty", "empty"],
            ],
          ],
          ["w_busy", "busy", [["p_busy", "busy"]]],
          ["w_empty", "empty", []],
        ],
      },
    ]),
  );
  assert.deepEqual(
    rows.map(({ code, id }) => `${id}:${code}`),
    [
      "w_busy:APPR",
      "p_busy:APPR",
      "routine_held:HOLD",
      "s_appr_new:APPR",
      "s_appr_old:APPR",
      "s_ask:ASK",
      "s_fail:FAIL",
      "s_stal:STAL",
      "s_done:DONE",
      "s_run:RUN",
      "s_idle:IDLE",
      "w_calm:RUN",
      "p_calm:RUN",
      "s_calm:RUN",
      "p_empty:",
      "w_empty:",
    ],
  );
  const lines = plain(
    inputOf([
      {
        attention: [["s_ask", "question"]],
        node: VPS01,
        sessions: [session("s_ask", 125), session("s_run", 1)],
        workspaces: [["w", "group", [["p", "project"]]]],
      },
    ]),
    SMALLEST,
  );
  assert.deepEqual(
    lines
      .slice(2, 4)
      .map((line) => [between(line, 25, 31), between(line, 76, 80)]),
    [
      ["ASK   ", "  2h"],
      ["ASK   ", "  2h"],
    ],
  );
});

void test("prints no escape code at all without color, and colors only ALM and WRN with color", () => {
  const lines = plain(example, SMALLEST);
  assert.equal(lines.join("\n").includes(ESC), false);
  const painted = colored(example, SMALLEST);
  painted.forEach((line, index) => {
    assert.equal(uncolored(line), lines[index]);
  });
  const row = (name: string) =>
    painted.find((line) => line.startsWith(`    ${name}`)) ?? "";
  assert.ok(
    painted[0]?.includes(
      `${BOLD_RED}  ALM 1+${RESET}${YELLOW}  WRN 1+${RESET}  RUN 2+`,
    ),
  );
  assert.ok(row("#415").includes(`${BOLD_RED}APPR${RESET}`));
  assert.ok(row("nightly report").includes(`${YELLOW}FAIL${RESET}`));
  assert.equal(row("fix login copy").includes(ESC), false);
});

void test("cuts long text between graphemes and ends it with ~", () => {
  [CODER, "e\u0301", "語"].forEach((grapheme) => {
    const name = between(
      plain(
        inputOf([
          {
            node: VPS01,
            sessions: [session("s", 1, { title: grapheme.repeat(40) })],
            workspaces: [["w", "w", [["p", "p"]]]],
          },
        ]),
        SMALLEST,
      )[4] ?? "",
      0,
      25,
    );
    assert.equal(visibleWidth(name), 25);
    assert.match(name, new RegExp(`^ {4}(?:${grapheme})+~ +$`, "u"));
  });
});

void test("passes every Node-supplied string through cell()", () => {
  SIZES.forEach((size) => {
    const text = shown(plain(hostile, { ...size, columns: 2000 }));
    assert.equal(leaksForged(text), false);
    assert.equal(text.includes("before\uFFFDAPPROVED\uFFFDoperator"), true);
    assert.equal(leaksForged(shown(plain(hostile, size))), false);
  });
  const wide = colored(hostile, { columns: 2000, rows: 60 });
  assert.equal(leaksForged(uncolored(shown(wide))), false);
});

void test("the status bar names each stale, partial or down Node with its reason, down Nodes first", () => {
  const input = inputOf([
    holderNamed("fresh"),
    holderNamed("old", { health: "stale" }),
    holderNamed("cut", { partial: true }),
    holderNamed("lagging", { partial: true, stale: true }),
    holderNamed("down", { health: "unreachable", lastFailure: "ssh" }),
    holderNamed("quiet", { health: "unreachable" }),
    holderNamed("opening", { health: "connecting" }),
  ]);
  assert.equal(
    plain(input, { columns: 240, rows: 24 })[0],
    "work  ALM 0+  WRN 0+  RUN 7+  NODE 3/7 down:ssh quiet:unreachable opening:connecting old:stale cut:partial lagging:stale,partial",
  );
  assert.equal(
    statusOf([holderNamed("fresh"), holderNamed("other")]),
    "work  ALM 0  WRN 0  RUN 2  NODE 2/2",
  );
});

void test("the status bar counts the Nodes it has no room to name as +N", () => {
  const bar =
    statusOf(
      Array.from({ length: 12 }, (_, index) =>
        holderNamed(`vps${String(index).padStart(2, "0")}`, {
          health: "unreachable",
          lastFailure: "ssh",
        }),
      ),
    ) ?? "";
  const match =
    /^work {2}ALM 0\+ {2}WRN 0\+ {2}RUN 12\+ {2}NODE 0\/12((?: vps\d\d:ssh)+) \+(\d+)$/u.exec(
      bar,
    );
  assert.ok(match, bar);
  const named = (match[1] ?? "").trim().split(" ");
  assert.equal(named[0], "vps00:ssh");
  assert.equal(named.length + Number(match[2]), 12);
  assert.ok(visibleWidth(bar) <= SMALLEST.columns);
});

void test("the status bar marks a count that may be low with +", () => {
  assert.equal(
    statusOf([approvalNode()]),
    "work  ALM 1  WRN 0  RUN 1  NODE 1/1",
  );
  assert.equal(
    statusOf([approvalNode({ partial: true })]),
    "work  ALM 1+  WRN 0+  RUN 1+  NODE 1/1 vps01:partial",
  );
  assert.equal(
    statusOf([approvalNode({ stale: true })]),
    "work  ALM 1+  WRN 0+  RUN 1+  NODE 1/1 vps01:stale",
  );
  assert.equal(
    statusOf([approvalNode(), { health: "connecting", node: VPS03 }]),
    "work  ALM 1+  WRN 0+  RUN 1+  NODE 1/2 vps03:connecting",
  );
  assert.equal(
    statusOf([
      {
        node: VPS01,
        sessions: [session("s_1", 1, { projectId: "p_a" })],
        workspaces: [["w_a", "a", [["p_a", "a"]]]],
      },
      {
        attention: [["s_1", "approval_pending"]],
        node: VPS03,
        sessions: [session("s_1", 1, { projectId: "p_b" })],
        workspaces: [["w_b", "b", [["p_b", "b"]]]],
      },
    ]),
    "work  ALM 0+  WRN 0+  RUN 1+  NODE 2/2",
    "two Nodes share a Session ID: the view kept one copy",
  );
  const flood = (count: number): Holding =>
    approvalNode({
      attention: Array.from(
        { length: count },
        (_, index) => [`s_${String(index)}`, "stalled"] as const,
      ),
      sessions: Array.from({ length: count }, (_, index) =>
        session(`s_${String(index)}`, 1, { state: "idle" }),
      ),
    });
  assert.equal(
    statusOf([flood(MAX_ATTENTION_ITEMS - 1)]),
    `work  ALM 0  WRN ${String(MAX_ATTENTION_ITEMS - 1)}  RUN 0  NODE 1/1`,
  );
  assert.equal(
    statusOf([flood(MAX_ATTENTION_ITEMS + 1)]),
    `work  ALM 0+  WRN ${String(MAX_ATTENTION_ITEMS)}+  RUN 0  NODE 1/1`,
  );
});

void test("below 80x24 draws one line that names the minimum on any terminal of 27 columns or more", () => {
  [
    { columns: 79, rows: 24 },
    { columns: 80, rows: 23 },
    { columns: 60, rows: 40 },
    { columns: 40, rows: 12 },
    { columns: 30, rows: 8 },
    { columns: 27, rows: 5 },
  ].forEach((size) => {
    const lines = colored(example, size);
    assert.equal(lines.length, 1);
    assert.ok(visibleWidth(lines[0] ?? "") <= size.columns, lines[0]);
    assert.match(lines[0] ?? "", /80x24/u);
  });
});

void test("marks a row ? when its Node is down, stale or unknown, never when it reads fresh", () => {
  const input = inputOf([
    holderNamed("fresh"),
    holderNamed("partial", { partial: true }),
    holderNamed("old", { health: "stale" }),
    holderNamed("lagging", { stale: true }),
    holderNamed("down", { health: "unreachable" }),
    holderNamed("opening", { health: "connecting" }),
  ]);
  const marked = new Map(treeRows(input).map(({ id, marker }) => [id, marker]));
  (
    [
      ["fresh", false],
      ["partial", false],
      ["old", true],
      ["lagging", true],
      ["down", true],
      ["opening", true],
    ] as const
  ).forEach(([name, expected]) => {
    assert.equal(marked.get(`s_${name}`), expected, name);
    assert.equal(marked.get(`routine_${name}`), expected, name);
  });
  const unregistered = {
    ...input,
    nodes: input.nodes.filter(({ hostLabel }) => hostLabel !== "fresh"),
  };
  assert.equal(
    treeRows(unregistered).find(({ id }) => id === "s_fresh")?.marker,
    true,
  );
  const fresh = holderNamed("fresh");
  const unknown = treeRows({ ...inputOf([fresh]), state: cockpitOf(fresh) });
  assert.deepEqual(
    unknown
      .filter(({ children }) => children.length === 0)
      .map(({ id, marker }) => [id, marker]),
    [
      ["routine_fresh", true],
      ["s_fresh", true],
    ],
  );
  const lines = plain(input, SMALLEST);
  const state = (name: string) =>
    between(
      lines.find((line) => line.startsWith(`    s_${name} `)) ?? "",
      25,
      31,
    );
  assert.equal(state("down"), "RUN ? ");
  assert.equal(state("fresh"), "RUN   ");
});

void test("AGE counts minutes, hours, days to 99d, weeks to 52w, then years up to 99y", () => {
  const hour = 60;
  const day = 24 * hour;
  const year = 365 * day;
  const cases: readonly (readonly [minutes: number, age: string])[] = [
    [-5, "<1m"],
    [0, "<1m"],
    [59, "59m"],
    [hour, "1h"],
    [day - 1, "23h"],
    [day, "1d"],
    [99 * day, "99d"],
    [100 * day, "14w"],
    [364 * day, "52w"],
    [year, "1y"],
    [99 * year, "99y"],
    [200 * year, "99y"],
  ];
  const lines = plain(
    inputOf([
      {
        node: VPS01,
        sessions: cases.map(([minutes], index) =>
          session(`age_${String(index)}`, minutes),
        ),
        workspaces: [["w", "w", [["p", "p"]]]],
      },
    ]),
    SMALLEST,
  );
  cases.forEach(([minutes, age], index) => {
    const line =
      lines.find((text) => text.startsWith(`    age_${String(index)} `)) ?? "";
    assert.equal(between(line, 76, 80), age.padStart(4), String(minutes));
  });
});

void test("an empty profile names the command that adds a Workspace", () => {
  assert.deepEqual(plain(inputOf([{ node: VPS01 }]), SMALLEST).slice(2), [
    "No Workspace yet. Add one: maia container create --input-stdin --dry-run",
  ]);
  assert.deepEqual(
    plain(inputOf([{ node: VPS01, partial: true }]), SMALLEST).slice(2),
    ["No Workspace read yet."],
  );
});

void test("at client-core's portfolio bounds the Tree fills the screen and counts the rows it leaves out", () => {
  const { projects, sessions, workspaces } = DEFAULT_PORTFOLIO_LIMITS;
  const projectIds = Array.from(
    { length: projects },
    (_, index) => `p_${String(index)}`,
  );
  const input = inputOf([
    {
      node: VPS01,
      sessions: Array.from({ length: sessions }, (_, index) =>
        session(`s_${String(index)}`, index % 900, {
          executor: {
            connectionId: "connection_claude_1",
            kind: "claude-code",
          },
          projectId: projectIds[index % projects] ?? "",
          title: `${WIDE} ${String(index)}`,
        }),
      ),
      workspaces: Array.from({ length: workspaces }, (_, index) => [
        `w_${String(index)}`,
        `workspace ${String(index)}`,
        projectIds
          .filter((_, project) => project % workspaces === index)
          .map((id) => [id, `project ${id}`] as const),
      ]),
    },
  ]);
  const total = workspaces + projects + sessions;
  assert.equal(treeRows(input).length, total);
  [SMALLEST, { columns: 240, rows: 60 }].forEach((size) => {
    const lines = plain(input, size);
    assert.equal(lines.length, size.rows);
    lines.forEach((line) => {
      assert.ok(visibleWidth(line) <= size.columns);
    });
    assert.equal(
      lines.at(-1),
      `... ${String(total - (size.rows - 3))} more rows`,
    );
  });
});
