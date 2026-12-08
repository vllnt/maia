import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import {
  failedWith,
  fakePage,
  type Sent,
  succeeded,
} from "../../testing/fake-page";

import { HISTORY_SIZE, readProjectPage } from "./programs";

const PROJECT = `project_${"a".repeat(32)}`;
const AT = "2026-12-05T10:00:00.000Z";
const GOALS_BLOCK = "blk_goals";
const LATER = "2026-12-05T10:15:00.000Z";
const AGENT = {
  agent: "Triage",
  principal: { id: "actor_local_user", kind: "person" },
  sessionId: "session_keeper",
} as const;

const HOME = {
  blocks: [
    {
      body: { text: "Ship the page." },
      id: "blk_about",
      keeper: "agent:triage",
      purpose: "What the Project is for.",
      revision: "2",
      type: "markdown",
    },
    {
      body: { operation: "goal.list", view: "goal" },
      id: GOALS_BLOCK,
      keeper: "node",
      purpose: "The Project's goals.",
      revision: "1",
      type: "live",
    },
  ],
  createdAt: AT,
  id: PROJECT,
  order: 0,
  projectId: PROJECT,
  purpose: "The Project at a glance.",
  revision: "2",
  schemaVersion: "maia.page/v1",
  slug: "home",
  state: "active",
  structureRevision: "1",
  title: "Home",
  updatedAt: LATER,
  updatedBy: AGENT,
};

const ENTRY = {
  actor: AGENT,
  at: LATER,
  blockIds: ["blk_about"],
  commandId: "command_rebuild",
  diffSummary: "Set blk_about.",
  operation: "project.page.patch",
  receiptId: "receipt_rebuild",
  revision: "2",
};

const methodOf = (sent: Sent): string =>
  String(
    Reflect.get(
      Reflect.get(JSON.parse(sent.body), "payload") as object,
      "method",
    ),
  );

const parametersOf = (sent: Sent): unknown =>
  Reflect.get(
    Reflect.get(JSON.parse(sent.body), "payload") as object,
    "parameters",
  );

/** A Node that keeps the Home at revision 2, rebuilt by an Agent, with older revisions than one page holds. */
const pageNode = (sent: Sent) =>
  methodOf(sent) === "project.page.show"
    ? succeeded(sent, {
        live: { [GOALS_BLOCK]: { refused: "role_denied" } },
        method: "project.page.show",
        metrics: {},
        page: HOME,
        schema: "maia.page/v1",
        summary: "The Home page of the Project.",
      })
    : succeeded(sent, {
        entries: [ENTRY],
        method: "project.page.history",
        nextBeforeRevision: "2",
        pageId: PROJECT,
      });

const runOn = async (answer: (sent: Sent) => Response) => {
  const page = fakePage(answer);
  const exit = await Effect.runPromiseExit(
    readProjectPage(PROJECT).pipe(
      Effect.provide(Layer.succeed(Connection, makeConnection(page.platform))),
    ),
  );
  return { exit, sent: page.sent };
};

describe("readProjectPage", () => {
  it("reads the Home by its slug, with what the Node read for its live blocks, and its latest revisions by the Project's id", async () => {
    const { exit, sent } = await runOn(pageNode);
    expect(sent.map((each) => [methodOf(each), parametersOf(each)])).toEqual(
      expect.arrayContaining([
        ["project.page.show", { projectId: PROJECT, slug: "home" }],
        [
          "project.page.history",
          { limit: HISTORY_SIZE, pageId: PROJECT, projectId: PROJECT },
        ],
      ]),
    );
    expect(exit._tag).toBe("Success");
    if (exit._tag !== "Success") return;
    expect(exit.value.page.revision).toBe("2");
    expect(exit.value.history.map(({ revision }) => revision)).toEqual(["2"]);
    expect(exit.value.olderRevisions).toBe(true);
    expect(exit.value.live).toEqual({
      [GOALS_BLOCK]: { refused: "role_denied" },
    });
    expect(exit.value.metrics).toEqual({});
  });

  it("fails as a whole when the Node refuses either read, so no page shows beside another's history", async () => {
    const { exit } = await runOn((sent) =>
      methodOf(sent) === "project.page.history"
        ? failedWith(sent, {
            code: "role_denied",
            message: "Not this Project.",
          })
        : pageNode(sent),
    );
    expect(exit._tag).toBe("Failure");
  });
});
