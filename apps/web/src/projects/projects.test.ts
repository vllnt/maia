import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../connection";
import {
  fakePage,
  listed,
  projectRecord,
  refused,
  succeeded,
} from "../testing/fake-page";

import {
  activeProject,
  listProjects,
  PROJECT_PARAMETER,
  projectLabel,
} from "./projects";

const ONE = { id: "project_one", name: "One" };
const TWO = { id: "project_two", name: "Two" };

/** The Project record numbered `index`. */
const numbered = (index: number) =>
  projectRecord(`project_${String(index)}`, `Project ${String(index)}`);

describe("the Projects of the Node", () => {
  it("lists project.list as id and name", async () => {
    const page = fakePage((sent) =>
      listed(sent, "project.list", [
        projectRecord(ONE.id, ONE.name),
        projectRecord(TWO.id, TWO.name),
      ]),
    );
    const layer = Layer.succeed(Connection, makeConnection(page.platform));
    const projects = await Effect.runPromise(
      listProjects.pipe(Effect.provide(layer)),
    );
    expect(projects).toStrictEqual([ONE, TWO]);
    expect(page.sent[0]?.body).toContain('"method":"project.list"');
  });

  it("reads every page, so a Node with more Projects than a page lists them all", async () => {
    const page = fakePage((sent) =>
      sent.body.includes('"afterCursor":"100"')
        ? listed(
            sent,
            "project.list",
            Array.from({ length: 50 }, (_, index) => numbered(100 + index)),
          )
        : succeeded(sent, {
            items: Array.from({ length: 100 }, (_, index) => numbered(index)),
            method: "project.list",
            nextCursor: "100",
          }),
    );
    const layer = Layer.succeed(Connection, makeConnection(page.platform));
    const projects = await Effect.runPromise(
      listProjects.pipe(Effect.provide(layer)),
    );
    expect(projects).toHaveLength(150);
    expect(projects.at(-1)).toStrictEqual({
      id: "project_149",
      name: "Project 149",
    });
    expect(page.sent).toHaveLength(2);
  });

  it("fails as denied when the Node refuses the read", async () => {
    const page = fakePage(refused);
    const layer = Layer.succeed(Connection, makeConnection(page.platform));
    const fault = await Effect.runPromise(
      listProjects.pipe(Effect.flip, Effect.provide(layer)),
    );
    expect(fault).toBe("denied");
  });

  it("works in the Project the address names", () => {
    expect(activeProject([ONE, TWO], TWO.id)).toBe(TWO);
  });

  it("falls back to the first Project when the address names none or one the Node does not list", () => {
    expect(activeProject([ONE, TWO])).toBe(ONE);
    expect(activeProject([ONE, TWO], "project_gone")).toBe(ONE);
  });

  it("has no active Project when the Node lists none", () => {
    expect(activeProject([], "project_one")).toBeUndefined();
  });

  it("names the address parameter project", () => {
    expect(PROJECT_PARAMETER).toBe("project");
  });

  it("names the active Project in the top bar, and says why when there is none", () => {
    const ready = { status: "ready", value: [ONE] } as const;
    expect(projectLabel(ready, ONE)).toBe("One");
    expect(projectLabel({ status: "loading" })).toBe("Loading Projects");
    expect(projectLabel({ fault: "offline", status: "failed" })).toBe(
      "Projects unavailable",
    );
    expect(projectLabel({ status: "ready", value: [] })).toBe("No Project");
  });
});
