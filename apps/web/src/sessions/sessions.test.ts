import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection, MAX_LIST_PAGES } from "../connection";
import {
  fakePage,
  listed,
  refused,
  sessionRecord,
  succeeded,
} from "../testing/fake-page";

import { listProjectSessions, listSessions } from "./sessions";

const run = <TValue, TFault>(
  page: ReturnType<typeof fakePage>,
  program: Effect.Effect<TValue, TFault, Connection>,
) =>
  Effect.runPromise(
    program.pipe(
      Effect.provide(Layer.succeed(Connection, makeConnection(page.platform))),
    ),
  );

describe("the Sessions of the Node", () => {
  it("lists the Sessions of one Project with the attention the Node flagged", async () => {
    const page = fakePage((sent) =>
      succeeded(sent, {
        attention: [{ attention: "stalled", sessionId: "session_two" }],
        items: [
          sessionRecord("session_one", { title: "Fix the flaky test" }),
          sessionRecord("session_two", { status: "working" }),
        ],
        method: "session.list",
      }),
    );
    const { items: entries } = await run(page, listSessions("project_one"));
    expect(entries.map(({ attention }) => attention)).toStrictEqual([
      undefined,
      "stalled",
    ]);
    expect(entries.map(({ session }) => session.title)).toStrictEqual([
      "Fix the flaky test",
      undefined,
    ]);
    expect(page.sent[0]?.body).toContain('"projectId":"project_one"');
  });

  it("asks for every Session when no Project is named", async () => {
    const page = fakePage((sent) => listed(sent, "session.list", []));
    expect(await run(page, listSessions())).toStrictEqual({
      items: [],
      more: false,
    });
    expect(page.sent[0]?.body).not.toContain("projectId");
  });

  it("reads the Sessions of each Project on its own, keyed by Project, with the instant of the read", async () => {
    const page = fakePage((sent) =>
      listed(
        sent,
        "session.list",
        sent.body.includes('"projectId":"project_one"')
          ? [sessionRecord("session_one", { title: "One" })]
          : [],
      ),
    );
    const { byProject, readAt } = await run(
      page,
      listProjectSessions(["project_one", "project_two"]),
    );
    expect([...byProject.keys()]).toStrictEqual(["project_one", "project_two"]);
    expect(
      byProject.get("project_one")?.map(({ session }) => session.title),
    ).toStrictEqual(["One"]);
    expect(byProject.get("project_two")).toStrictEqual([]);
    expect(page.sent).toHaveLength(2);
    expect(readAt).toBeGreaterThan(0);
  });

  it("reads every page of a Project past the first 100, after the cursor each page names", async () => {
    const page = fakePage((sent) => {
      const second = sent.body.includes('"afterCursor":"100"');
      const items = Array.from({ length: second ? 6 : 100 }, (_, index) =>
        sessionRecord(`session_${String(index + (second ? 100 : 0))}`),
      );
      return succeeded(sent, {
        items,
        method: "session.list",
        ...(second ? {} : { nextCursor: "100" }),
      });
    });
    const { byProject, more } = await run(
      page,
      listProjectSessions(["project_one"]),
    );
    expect(byProject.get("project_one")).toHaveLength(106);
    expect(byProject.get("project_one")?.at(-1)?.session.id).toBe(
      "session_105",
    );
    expect(more.size).toBe(0);
    expect(page.sent).toHaveLength(2);
  });

  it("says the list holds more when the Node still names a cursor after the last page it reads", async () => {
    let read = 0;
    const page = fakePage((sent) => {
      read += 1;
      return succeeded(sent, {
        items: [sessionRecord(`session_${String(read)}`)],
        method: "session.list",
        nextCursor: String(read),
      });
    });
    const { byProject, more } = await run(
      page,
      listProjectSessions(["project_one"]),
    );
    expect(more.has("project_one")).toBe(true);
    expect(byProject.get("project_one")).toHaveLength(MAX_LIST_PAGES);
  });

  it("fails as denied when the Node refuses the read", async () => {
    const page = fakePage(refused);
    const fault = await run(
      page,
      listSessions("project_one").pipe(Effect.flip),
    );
    expect(fault).toBe("denied");
  });
});
