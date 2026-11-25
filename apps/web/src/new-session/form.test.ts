import { describe, expect, it } from "vitest";

import type { HarnessOption } from "../composer";

import {
  type Attempt,
  createParameters,
  type NewSessionDraft,
  newSessionForm,
  PROJECT_REQUIRED,
  retryCommandId,
} from "./form";

const ONE = { id: "project_one", name: "One" };
const TWO = { id: "project_two", name: "Two" };
const PROJECTS = [ONE, TWO];
const HARNESSES: readonly HarnessOption[] = [
  { id: "harness-a", label: "Harness A" },
  { id: "harness-b", label: "Harness B" },
];

const draft = (fields: Partial<NewSessionDraft> = {}): NewSessionDraft => ({
  harnessId: "",
  projectId: ONE.id,
  title: "",
  ...fields,
});

describe("the New Session form", () => {
  it("needs a Project the app read", () => {
    const none = newSessionForm(draft({ projectId: "" }), {
      projects: PROJECTS,
    });
    expect(none.problems.project).toBe(PROJECT_REQUIRED);
    expect(none.request).toBeUndefined();
    const gone = newSessionForm(draft({ projectId: "project_gone" }), {
      projects: PROJECTS,
    });
    expect(gone.problems.project).toBe(PROJECT_REQUIRED);
    expect(gone.request).toBeUndefined();
  });

  it("builds the request with the Project alone when nothing else is set", () => {
    const form = newSessionForm(draft({ projectId: TWO.id }), {
      projects: PROJECTS,
    });
    expect(form.problems).toStrictEqual({});
    expect(form.request).toStrictEqual({ projectId: TWO.id });
  });

  it("trims the title and leaves an empty one out", () => {
    expect(
      newSessionForm(draft({ title: "  Fix the build  " }), {
        projects: PROJECTS,
      }).request,
    ).toStrictEqual({ projectId: ONE.id, title: "Fix the build" });
    expect(
      newSessionForm(draft({ title: "   " }), { projects: PROJECTS }).request,
    ).toStrictEqual({ projectId: ONE.id });
  });

  it("takes a title at the operation's limit and refuses one past it", () => {
    // The limit is session.create's own: 80 characters.
    const atLimit = newSessionForm(draft({ title: "a".repeat(80) }), {
      projects: PROJECTS,
    });
    expect(atLimit.problems.title).toBeUndefined();
    expect(atLimit.request?.title).toHaveLength(80);
    const past = newSessionForm(draft({ title: "a".repeat(81) }), {
      projects: PROJECTS,
    });
    expect(past.problems.title).toMatch(/^The title must be .*80\.$/u);
    expect(past.request).toBeUndefined();
  });

  it("refuses a title of more than one line, in the schema's words", () => {
    const form = newSessionForm(draft({ title: "One\nTwo" }), {
      projects: PROJECTS,
    });
    expect(form.problems.title).toBe(
      "The title must be a one-line title of 1 to 80 characters without surrounding spaces.",
    );
    expect(form.request).toBeUndefined();
  });

  it("reports a missing Project and a bad title together", () => {
    const form = newSessionForm(
      draft({ projectId: "", title: "a".repeat(81) }),
      { projects: PROJECTS },
    );
    expect(Object.keys(form.problems)).toStrictEqual(["project", "title"]);
  });

  it("hides the harness selector without harnesses from the Node", () => {
    const refused = newSessionForm(draft({ harnessId: "harness-a" }), {
      projects: PROJECTS,
    });
    expect(refused.harnesses).toBeUndefined();
    expect(refused.request).toStrictEqual({ projectId: ONE.id });
    const empty = newSessionForm(draft(), {
      harnesses: [],
      projects: PROJECTS,
    });
    expect(empty.harnesses).toBeUndefined();
  });

  it("offers the Node's harnesses and sends the one picked as the executor", () => {
    const form = newSessionForm(draft({ harnessId: "harness-b" }), {
      harnesses: HARNESSES,
      projects: PROJECTS,
    });
    expect(form.harnesses).toBe(HARNESSES);
    expect(form.request).toStrictEqual({
      executor: "harness-b",
      projectId: ONE.id,
    });
  });

  it("leaves the executor to the Node when none is picked, or the pick is no longer listed", () => {
    const data = { harnesses: HARNESSES, projects: PROJECTS };
    expect(newSessionForm(draft(), data).request).toStrictEqual({
      projectId: ONE.id,
    });
    expect(
      newSessionForm(draft({ harnessId: "harness-gone" }), data).request,
    ).toStrictEqual({ projectId: ONE.id });
  });
});

describe("the command ID of a send", () => {
  const last: Attempt = {
    commandId: "command_last",
    request: { projectId: ONE.id, title: "Fix" },
  };

  it("reuses the last command ID for the same request", () => {
    expect(retryCommandId(last, { projectId: ONE.id, title: "Fix" })).toBe(
      "command_last",
    );
  });

  it("takes a fresh ID for a changed request or a first send", () => {
    expect(retryCommandId(last, { projectId: TWO.id, title: "Fix" })).toBe(
      undefined,
    );
    expect(retryCommandId(last, { projectId: ONE.id })).toBe(undefined);
    expect(
      retryCommandId(last, {
        executor: "harness-a",
        projectId: ONE.id,
        title: "Fix",
      }),
    ).toBe(undefined);
    expect(retryCommandId(undefined, { projectId: ONE.id })).toBe(undefined);
  });
});

describe("the session.create parameters", () => {
  it("names the Workspace, the command and only the fields the request sets", () => {
    expect(
      createParameters({ projectId: ONE.id }, "workspace_one", "command_one"),
    ).toStrictEqual({
      commandId: "command_one",
      expectedRevision: "0",
      workspaceId: "workspace_one",
    });
    expect(
      createParameters(
        { executor: "harness-a", projectId: ONE.id, title: "Fix" },
        "workspace_one",
        "command_one",
      ),
    ).toStrictEqual({
      commandId: "command_one",
      executor: "harness-a",
      expectedRevision: "0",
      title: "Fix",
      workspaceId: "workspace_one",
    });
  });
});
