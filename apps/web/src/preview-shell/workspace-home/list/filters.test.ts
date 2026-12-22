import { describe, expect, it } from "vitest";

import type { SessionRow } from "../..";

import {
  applyFilters,
  filtersOf,
  NO_FILTERS,
  NO_PROJECT_KEY,
  onlyProjectOf,
  queryOf,
  toggled,
} from "./filters";
import type { HomeRow } from "./list";

const readOf = (query: string) => {
  const parameters = new URLSearchParams(query);
  return (name: string) => parameters.get(name);
};

const ids = (kept: readonly HomeRow[]) => kept.map(({ session: { id } }) => id);

const row = (
  id: string,
  status: SessionRow["status"],
  {
    agent,
    projectId,
  }: Partial<Pick<HomeRow, "projectId">> &
    Pick<Partial<SessionRow>, "agent"> = {},
): HomeRow => ({
  line: "",
  ...(projectId === undefined ? {} : { projectId }),
  projectName: projectId ?? "No Project",
  session: {
    age: "1h",
    ...(agent === undefined ? {} : { agent }),
    executor: "alpha",
    id,
    result: "",
    status,
    statusLine: "",
    title: id,
    when: "1h ago",
  },
});

describe("filters in the address", () => {
  it("reads Project, status and mine from the query, dropping an unknown status", () => {
    expect(
      filtersOf(
        readOf("project=web,docs&status=failed,bogus,needs-you&mine=1"),
      ),
    ).toEqual({
      mine: true,
      projects: ["web", "docs"],
      statuses: ["failed", "needs-you"],
    });
    expect(filtersOf(readOf(""))).toEqual(NO_FILTERS);
  });

  it("writes them back, keeping the address's other parameters, and round-trips", () => {
    const filters = {
      mine: true,
      projects: ["web"],
      statuses: ["failed" as const],
    };
    const query = queryOf(filters, "panel=sessions");
    expect(query).toBe("?panel=sessions&project=web&status=failed&mine=1");
    expect(filtersOf(readOf(query.slice(1)))).toEqual(filters);
  });

  it("leaves no parameter for an empty filter", () => {
    expect(queryOf(NO_FILTERS, "project=web&mine=1")).toBe("");
  });
});

describe("applyFilters", () => {
  const rows = [
    row("a", "failed", { projectId: "web" }),
    row("b", "idle", { projectId: "docs" }),
    row("c", "needs-you"),
    row("d", "running", {
      agent: { id: "agent-1", name: "Reviewer" },
      projectId: "web",
    }),
  ];

  it("keeps every row with no filter", () => {
    expect(ids(applyFilters(rows, NO_FILTERS))).toEqual(["a", "b", "c", "d"]);
  });

  it("keeps the chosen Projects, with the key for no Project", () => {
    expect(
      ids(applyFilters(rows, { ...NO_FILTERS, projects: ["web"] })),
    ).toEqual(["a", "d"]);
    expect(
      ids(applyFilters(rows, { ...NO_FILTERS, projects: [NO_PROJECT_KEY] })),
    ).toEqual(["c"]);
  });

  it("keeps the chosen status groups (unread counts as idle)", () => {
    expect(
      ids(
        applyFilters([...rows, row("e", "unread")], {
          ...NO_FILTERS,
          statuses: ["idle", "failed"],
        }),
      ),
    ).toEqual(["a", "b", "e"]);
  });

  it("keeps only Sessions no Agent started for mine", () => {
    expect(ids(applyFilters(rows, { ...NO_FILTERS, mine: true }))).toEqual([
      "a",
      "b",
      "c",
    ]);
  });
});

describe("onlyProjectOf and toggled", () => {
  it("names the one Project a New Session starts in, none for several or No Project", () => {
    expect(onlyProjectOf({ ...NO_FILTERS, projects: ["web"] })).toBe("web");
    expect(
      onlyProjectOf({ ...NO_FILTERS, projects: ["web", "docs"] }),
    ).toBeUndefined();
    expect(
      onlyProjectOf({ ...NO_FILTERS, projects: [NO_PROJECT_KEY] }),
    ).toBeUndefined();
    expect(onlyProjectOf(NO_FILTERS)).toBeUndefined();
  });

  it("adds a missing value and takes out a present one", () => {
    expect(toggled(["a"], "b")).toEqual(["a", "b"]);
    expect(toggled(["a", "b"], "a")).toEqual(["b"]);
  });
});
