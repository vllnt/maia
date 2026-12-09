import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import {
  failedWith,
  fakePage,
  type Sent,
  succeeded,
} from "../../testing/fake-page";

import {
  changeProjectPage,
  HISTORY_SIZE,
  readOlderHistory,
  readProjectPage,
  readProjectPages,
} from "./programs";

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

const runProgram = async <TValue, TError>(
  program: Effect.Effect<TValue, TError, Connection>,
  answer: (sent: Sent) => Response,
) => {
  const page = fakePage(answer);
  const exit = await Effect.runPromiseExit(
    program.pipe(
      Effect.provide(Layer.succeed(Connection, makeConnection(page.platform))),
    ),
  );
  return { exit, sent: page.sent };
};

const runOn = (answer: (sent: Sent) => Response) =>
  runProgram(readProjectPage(PROJECT), answer);

/** The parameters of the first request a fake Node received. */
const firstOf = (sent: readonly Sent[]): unknown => sent.map(parametersOf)[0];

/** A Node that refuses every write: a test reads the request alone. */
const refusing = (sent: Sent) =>
  failedWith(sent, { code: "frame_invalid", message: "Not this time." });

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
    expect(exit.value.olderBefore).toBe("2");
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

describe("the Home tab's other reads", () => {
  it("lists archived pages too, and reads an older chunk of history before a revision", async () => {
    const listed = await runProgram(readProjectPages(PROJECT), (sent) =>
      succeeded(sent, { method: "project.page.list", pages: [] }),
    );
    expect(firstOf(listed.sent)).toEqual({
      includeArchived: true,
      projectId: PROJECT,
    });
    const older = await runProgram(
      readOlderHistory(PROJECT, "page_release", "21"),
      (sent) =>
        succeeded(sent, {
          entries: [ENTRY],
          method: "project.page.history",
          pageId: "page_release",
        }),
    );
    expect(firstOf(older.sent)).toEqual({
      beforeRevision: "21",
      limit: HISTORY_SIZE,
      pageId: "page_release",
      projectId: PROJECT,
    });
    expect(older.exit._tag === "Success" && older.exit.value).toEqual({
      entries: [ENTRY],
    });
  });
});

describe("changeProjectPage", () => {
  it("sends each change with a command ID and the revision it read", async () => {
    const cases = [
      [
        {
          kind: "create",
          purpose: "Where it stands.",
          slug: "release",
          title: "Release",
        },
        {
          projectId: PROJECT,
          purpose: "Where it stands.",
          slug: "release",
          title: "Release",
        },
        "project.page.create",
      ],
      [
        { kind: "archive", pageId: "page_release", revision: "4" },
        { expectedRevision: "4", pageId: "page_release", projectId: PROJECT },
        "project.page.archive",
      ],
      [
        {
          kind: "restore",
          pageId: "page_release",
          revision: "5",
          toRevision: "4",
        },
        {
          expectedRevision: "5",
          pageId: "page_release",
          projectId: PROJECT,
          toRevision: "4",
        },
        "project.page.restore",
      ],
      [
        { kind: "move", pageId: "page_release", place: { after: PROJECT } },
        { after: PROJECT, pageId: "page_release", projectId: PROJECT },
        "project.page.move",
      ],
    ] as const;
    const runs = await Promise.all(
      cases.map(async ([change]) =>
        runProgram(changeProjectPage(PROJECT, change), refusing),
      ),
    );
    expect(runs.map(({ sent }) => sent.map(methodOf))).toEqual(
      cases.map((each) => [each[2]]),
    );
    expect(runs.map(({ sent }) => firstOf(sent))).toMatchObject(
      cases.map(([, expected]) => expected),
    );
    expect(
      runs.every(
        ({ sent }) =>
          typeof Reflect.get(new Object(firstOf(sent)), "commandId") ===
          "string",
      ),
    ).toBe(true);
  });

  it("renames with page.set at the structure revision read, and keeps the person's text when someone changed the page first", async () => {
    const rename = changeProjectPage(PROJECT, {
      kind: "rename",
      pageId: "page_release",
      purpose: "Where the release stands.",
      structureRevision: "3",
      title: "Release board",
    });
    const renamed = await runProgram(rename, refusing);
    expect(firstOf(renamed.sent)).toMatchObject({
      expectedStructureRevision: "3",
      ops: [
        {
          op: "page.set",
          purpose: "Where the release stands.",
          title: "Release board",
        },
      ],
    });
    const stale = await runProgram(rename, (sent) =>
      succeeded(sent, {
        code: "page_revision_conflict",
        conflicts: [],
        method: "project.page.patch",
        outcome: "conflict",
        pageId: "page_release",
        pageRevision: "6",
        structure: { current: "4", expected: "3" },
      }),
    );
    expect(stale.exit._tag).toBe("Failure");
    expect(JSON.stringify(stale.exit)).toContain("Maia kept your text");
  });

  it("says the Node's words when it refuses a change", async () => {
    const { exit } = await runProgram(
      changeProjectPage(PROJECT, {
        kind: "move",
        pageId: "page_release",
        place: { before: PROJECT },
      }),
      (sent) =>
        failedWith(sent, {
          code: "page_home_required",
          message: "The Home Page stays first.",
        }),
    );
    expect(JSON.stringify(exit)).toContain("The Home Page stays first.");
  });
});
