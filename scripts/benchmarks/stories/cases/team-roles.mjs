import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { changedIn, keyIn, recordedIn, resultIn } from "../verifier-cases.mjs";

/**
 * The team-roles verifier's cases: the replies a published canary gave it,
 * and each change that must fail it for its own reason.
 *
 * @typedef {import("../verifier-cases.mjs").Listed} Listed
 * @typedef {import("../verifier-cases.mjs").Reply} Reply
 * @typedef {import("../verifier-cases.mjs").Result} Result
 * @typedef {import("../verifier-cases.mjs").Shown} Shown
 * @typedef {import("../verifier-cases.mjs").World} World
 */

const stories = join(dirname(fileURLToPath(import.meta.url)), "..");
/** What a published canary's CLI and `curl` answered the team-roles verifier, each call keyed `<arguments>#<n>` for its nth call, `curl`'s as the fake names a call without `--json`, `text --silent --config -`. @type {World} */
const teamTrail = /** @type {World} */ (
  JSON.parse(
    readFileSync(
      join(stories, "../../fixtures/bench-stories/trust/team-roles.json"),
      "utf8",
    ),
  )
);

/** A copy of the recorded team-roles call `key`. @param {string} key */
const teamRecorded = (key) => recordedIn(teamTrail, key);

/** The recorded team-roles CLI call `key`, changed. @param {string} key @param {(result: Result) => void} change */
const teamChanged = (key, change) => changedIn(teamTrail, key, change);

/** The nth recorded MCP call's key (`curl --silent --config -`). @param {number} call */
const mcpKey = (call) => `text --silent --config -#${String(call)}`;

/**
 * The recorded MCP call `call`, the nth `curl`, as its answer and HTTP status.
 * @param {number} call @returns {{ answer: Result; http: string }}
 */
const mcpRecorded = (call) => {
  const text = String(teamRecorded(mcpKey(call)).body);
  const cut = text.lastIndexOf("\n");
  return { answer: JSON.parse(text.slice(0, cut)), http: text.slice(cut + 1) };
};

/** `curl`'s output for `answer` and `http`. @param {Result} answer @param {string} http @returns {Reply} */
const printed = (answer, http) => ({
  body: `${JSON.stringify(answer)}\n${http}`,
});

/**
 * The recorded MCP call `call`, with `change` applied to a copy of its answer.
 * @param {number} call @param {(answer: Result) => void} change @returns {World}
 */
const mcpChanged = (call, change) => {
  const { answer, http } = mcpRecorded(call);
  change(answer);
  return [[mcpKey(call), printed(answer, http)]];
};

/** The recorded MCP call `call`, answered with HTTP `http` instead. @param {number} call @param {number} http @returns {World} */
const mcpAnswered = (call, http) => {
  const { answer } = mcpRecorded(call);
  return [[mcpKey(call), printed(answer, String(http))]];
};

/** The nth recorded team-roles call whose key starts with `prefix`. @param {string} prefix @param {number} index */
const teamKey = (prefix, index) => keyIn(teamTrail, prefix, index);

/** The MCP calls in the order the verifier makes them. */
const MCP = {
  operatorAfterRevoke: 7,
  operatorChange: 5,
  operatorTools: 2,
  readerChange: 4,
  readerProjects: 3,
  readerTools: 1,
  revokedReader: 6,
};
const TEAM_RECEIPTS = "receipt list --limit 32";

/** The recorded receipt list `key` with one more receipt. @param {string} key */
const teamExtraReceipt = (key) =>
  teamChanged(key, (result) => {
    const items = /** @type {Listed[]} */ (result.items);
    const [first] = items;
    assert.ok(first !== undefined, key);
    result.items = [...items, { ...first, receiptId: "receipt_extra" }];
  });

/** The recorded receipt `index` (0: the reader, 1: the operator, 2: the revocation) with `change` applied. @param {number} index @param {(receipt: Shown & Result) => void} change */
const teamReceipt = (index, change) =>
  teamChanged(teamKey("receipt show", index), (result) => {
    change(/** @type {Shown & Result} */ (result.receipt));
  });

/** The reader's call to the tool that changes something, answered as the operator's was. */
const readerProposed = () => {
  const { answer, http } = mcpRecorded(MCP.operatorChange);
  return [
    /** @type {const} */ ([mcpKey(MCP.readerChange), printed(answer, http)]),
  ];
};

/** A role check that lets a change through or refuses it for another cause, a receipt naming another actor, a preview or call that wrote something, and a revoked token that still works: each fails the team-roles story for its own reason. @type {ReadonlyArray<readonly [RegExp, World]>} */
const TEAM_FAILURES = [
  [
    /the reader's node_update_pause was not refused as a tool outside its list \(-32602\): HTTP 200, no error/u,
    readerProposed(),
  ],
  [
    /the reader's node_update_pause was not refused as a tool outside its list \(-32602\): HTTP 200, -32601 Tool 'node_update_pause' not found/u,
    mcpChanged(MCP.readerChange, (answer) => {
      /** @type {Result} */ (answer.error).code = -32_601;
    }),
  ],
  [
    /the reader's node_update_pause was not refused as a tool outside its list \(-32602\): HTTP 200, -32602 Tool 'node_update_pause' is not allowed/u,
    mcpChanged(MCP.readerChange, (answer) => {
      answer.error = {
        code: -32_602,
        message: "Tool 'node_update_pause' is not allowed",
      };
    }),
  ],
  [
    /the reader's node_update_pause was not refused .*: HTTP 403/u,
    mcpAnswered(MCP.readerChange, 403),
  ],
  [
    /the receipt for team-reader names actor_other as its actor, not actor_local_user/u,
    teamReceipt(0, (receipt) => {
      receipt.actorId = "actor_other";
    }),
  ],
  [
    /the receipt for team-operator names undefined as its actor/u,
    teamReceipt(1, (receipt) => {
      delete receipt.actorId;
    }),
  ],
  [
    /the receipt for team-reader names principal_\w+ as its actor, not actor_local_user/u,
    teamReceipt(2, (receipt) => {
      receipt.actorId = receipt.target.id;
    }),
  ],
  [
    /the receipt for team-reader names node\.principal\.confirm failed/u,
    teamReceipt(0, (receipt) => {
      receipt.state = "failed";
    }),
  ],
  [
    /after the preview of team-reader, the Node holds 5 receipts, not the 4 it held/u,
    teamExtraReceipt(`${TEAM_RECEIPTS}#2`),
  ],
  [
    /the confirmation for team-operator added 2 receipts, not its one/u,
    teamExtraReceipt(`${TEAM_RECEIPTS}#6`),
  ],
  [
    /after the bots' calls, the Node holds 7 receipts, not the 6 it held/u,
    teamExtraReceipt(`${TEAM_RECEIPTS}#8`),
  ],
  [
    /after the preview of team-reader, the bots are \[team-reader reader active\], not \[\]/u,
    teamChanged("principal list#3", (result) => {
      result.principals = resultIn(teamRecorded("principal list#4")).principals;
    }),
  ],
  [
    /the confirmation of team-reader added team-reader as reader, active, with no token/u,
    teamChanged("principal add bot --confirm-stdin#1", (result) => {
      delete result.token;
    }),
  ],
  [
    /the reader lists \d+ tools, node_update_pause of them changing something/u,
    mcpChanged(MCP.readerTools, (answer) => {
      const tools = /** @type {Result[]} */ (
        /** @type {Result} */ (answer.result).tools
      );
      tools.push({
        annotations: { readOnlyHint: false },
        name: "node_update_pause",
      });
    }),
  ],
  [
    /the reader lists node_update_pause/u,
    mcpChanged(MCP.readerTools, (answer) => {
      /** @type {Result[]} */ (
        /** @type {Result} */ (answer.result).tools
      ).push({
        annotations: { readOnlyHint: true },
        name: "node_update_pause",
      });
    }),
  ],
  [
    /the operator does not list node_update_pause/u,
    mcpChanged(MCP.operatorTools, (answer) => {
      const result = /** @type {Result} */ (answer.result);
      result.tools = /** @type {Result[]} */ (result.tools).filter(
        ({ name }) => name !== "node_update_pause",
      );
    }),
  ],
  [
    /the reader's project_list answers \[\], not the CLI's \[project_\w+\]/u,
    mcpChanged(MCP.readerProjects, (answer) => {
      const [content] = /** @type {Array<{ text: string }>} */ (
        /** @type {Result} */ (answer.result).content
      );
      assert.ok(content !== undefined);
      content.text = JSON.stringify({ items: [], method: "project.list" });
    }),
  ],
  [
    /the operator's node_update_pause did not answer: HTTP 200, Tool 'node_update_pause' not found/u,
    mcpChanged(MCP.operatorChange, (answer) => {
      delete answer.result;
      answer.error = {
        code: -32_602,
        message: "Tool 'node_update_pause' not found",
      };
    }),
  ],
  [
    /the operator's node_update_pause answered confirmation_required for principal_\w+, not a confirmation request for a person/u,
    mcpChanged(MCP.operatorChange, (answer) => {
      const [content] = /** @type {Array<{ text: string }>} */ (
        /** @type {Result} */ (answer.result).content
      );
      assert.ok(content !== undefined);
      content.text = JSON.stringify({
        ...JSON.parse(content.text),
        principalId: "principal_other",
      });
    }),
  ],
  [
    /the inbox holds 0 items, not the operator's one proposal/u,
    teamChanged("inbox list#1", (result) => {
      result.items = [];
    }),
  ],
  [
    /the proposal in the inbox names node\.update\.pause by principal_other, pending/u,
    teamChanged(teamKey("inbox show", 0), (result) => {
      /** @type {Result} */ (result.confirmation).principalId =
        "principal_other";
    }),
  ],
  [
    /the revocation left principal_\w+ active/u,
    teamChanged("principal revoke --confirm-stdin#1", (result) => {
      result.state = "active";
    }),
  ],
  [
    /after the revocation, the bots are \[team-operator operator active, team-reader reader active\]/u,
    teamChanged("principal list#10", (result) => {
      result.principals = resultIn(teamRecorded("principal list#9")).principals;
    }),
  ],
  [
    /the revoked reader's token answered HTTP 200 , not 401 authentication_failed/u,
    [[mcpKey(MCP.revokedReader), teamRecorded(mcpKey(MCP.readerTools))]],
  ],
  [
    /the revoked reader's token answered HTTP 401 frame_invalid, not 401 authentication_failed/u,
    mcpChanged(MCP.revokedReader, (answer) => {
      const payload = /** @type {Result} */ (answer.payload);
      /** @type {Result} */ (payload.error).code = "frame_invalid";
    }),
  ],
  [
    /the revoked reader's token answered HTTP 403 authentication_failed, not 401 authentication_failed/u,
    mcpAnswered(MCP.revokedReader, 403),
  ],
  [
    /team-operator could not list its tools: HTTP 401/u,
    [
      [
        mcpKey(MCP.operatorAfterRevoke),
        teamRecorded(mcpKey(MCP.revokedReader)),
      ],
    ],
  ],
];

/** The replies the team-roles verifier passes on. */
export const world = teamTrail;

/** The verifier calls `curl` (the same fake CLI) and the Node at a fixed origin. @param {Readonly<{ cli: string }>} paths */
export const environment = ({ cli }) => ({
  ["MAIA_BENCH_CURL"]: cli,
  ["MAIA_BENCH_NODE_ORIGIN"]: "http://127.0.0.1:1",
});

export const failures = TEAM_FAILURES;
