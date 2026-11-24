import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../connection";
import { fakePage, listed, refused, sessionRecord } from "../testing/fake-page";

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
  it("lists the Sessions of one Project as title, state and the time in UTC", async () => {
    const page = fakePage((sent) =>
      listed(sent, "session.list", [
        sessionRecord("session_one", { title: "Fix the flaky test" }),
        sessionRecord("session_two", { state: "waiting-approval" }),
      ]),
    );
    const rows = await run(page, listSessions("project_one"));
    expect(rows).toStrictEqual([
      {
        id: "session_one",
        state: "Running",
        title: "Fix the flaky test",
        tone: "success",
        updatedAt: "2026-11-23T08:00:00.000Z",
        updatedLabel: "2026-11-23 08:00 UTC",
      },
      {
        id: "session_two",
        state: "Waiting approval",
        title: "Untitled Session",
        tone: "warning",
        updatedAt: "2026-11-23T08:00:00.000Z",
        updatedLabel: "2026-11-23 08:00 UTC",
      },
    ]);
    expect(page.sent[0]?.body).toContain('"projectId":"project_one"');
  });

  it("asks for every Session when no Project is named", async () => {
    const page = fakePage((sent) => listed(sent, "session.list", []));
    expect(await run(page, listSessions())).toStrictEqual([]);
    expect(page.sent[0]?.body).not.toContain("projectId");
  });

  it("reads the Sessions of each Project on its own, keyed by Project", async () => {
    const page = fakePage((sent) =>
      listed(
        sent,
        "session.list",
        sent.body.includes('"projectId":"project_one"')
          ? [sessionRecord("session_one", { title: "One" })]
          : [],
      ),
    );
    const byProject = await run(
      page,
      listProjectSessions(["project_one", "project_two"]),
    );
    expect([...byProject.keys()]).toStrictEqual(["project_one", "project_two"]);
    expect(
      byProject.get("project_one")?.map(({ title }) => title),
    ).toStrictEqual(["One"]);
    expect(byProject.get("project_two")).toStrictEqual([]);
    expect(page.sent).toHaveLength(2);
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
