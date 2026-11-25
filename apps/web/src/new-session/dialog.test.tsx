import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { CommandState } from "../host";

import type { Created } from "./commands";
import { NewSessionFields, NODE_DEFAULT, returnFocusTo } from "./dialog";
import { type NewSessionDraft, newSessionForm, PROJECT_REQUIRED } from "./form";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const PROJECTS = [
  { id: "project_one", name: "One" },
  { id: "project_two", name: "Two" },
];

const IDLE: CommandState<Created> = { status: "idle" };

const render = ({
  attempted = false,
  draft = { harnessId: "", projectId: "", title: "" },
  harnesses,
  state = IDLE,
}: {
  readonly attempted?: boolean;
  readonly draft?: NewSessionDraft;
  readonly harnesses?: readonly {
    readonly id: string;
    readonly label: string;
  }[];
  readonly state?: CommandState<Created>;
}) =>
  renderToStaticMarkup(
    <NewSessionFields
      attempted={attempted}
      draft={draft}
      form={newSessionForm(draft, {
        ...(harnesses === undefined ? {} : { harnesses }),
        projects: PROJECTS,
      })}
      onCancel={ignore}
      onChange={ignore}
      onSend={ignore}
      projects={PROJECTS}
      state={state}
    />,
  );

describe("the New Session fields", () => {
  it("lists the Projects the app read, with none chosen, and a labelled title", () => {
    const markup = render({});
    expect(markup).toContain('<option value="project_one">One</option>');
    expect(markup).toContain('<option value="project_two">Two</option>');
    expect(markup).toMatch(
      /<option disabled="" value=""[^>]*>Choose a Project/u,
    );
    expect(markup).toContain(">Title</label>");
    expect(markup).toContain(">Create Session</button>");
  });

  it("shows a missing Project only once the person pressed Create Session", () => {
    expect(render({})).not.toContain(PROJECT_REQUIRED);
    const markup = render({ attempted: true });
    expect(markup).toContain(PROJECT_REQUIRED);
    expect(markup).toContain('aria-invalid="true"');
  });

  it("shows a title past the limit at once", () => {
    const markup = render({
      draft: { harnessId: "", projectId: "project_one", title: "a".repeat(81) },
    });
    expect(markup).toMatch(/The title must be [^<]*80\./u);
  });

  it("has no harness selector without harnesses from the Node, and one with them", () => {
    expect(render({})).not.toContain(">Harness</label>");
    const markup = render({
      harnesses: [{ id: "harness-a", label: "Harness A" }],
    });
    expect(markup).toContain(">Harness</label>");
    expect(markup).toContain(
      `<option value="" selected="">${NODE_DEFAULT}</option>`,
    );
    expect(markup).toContain('<option value="harness-a">Harness A</option>');
  });

  it("keeps the input and shows the Node's words after a refusal", () => {
    const markup = render({
      draft: {
        harnessId: "",
        projectId: "project_two",
        title: "Fix the build",
      },
      state: {
        status: "failed",
        text: "The harness-a executor is not registered on this node.",
      },
    });
    expect(markup).toContain('value="Fix the build"');
    expect(markup).toContain(
      '<option value="project_two" selected="">Two</option>',
    );
    expect(markup).toMatch(
      /role="alert"[^>]*>[\s\S]*The harness-a executor is not registered on this node\./u,
    );
  });

  it("says it is creating while the Node answers", () => {
    const markup = render({ state: { status: "running" } });
    expect(markup).toContain('aria-disabled="true"');
    expect(markup).toContain("Creating…");
  });
});

describe("closing the dialog", () => {
  it("gives focus back to the button that opened it, in place of the library's default", () => {
    const calls: string[] = [];
    const trigger = {
      focus: () => {
        calls.push("focus");
      },
    } as unknown as HTMLElement;
    returnFocusTo(trigger)({
      preventDefault: () => {
        calls.push("preventDefault");
      },
    });
    expect(calls).toStrictEqual(["preventDefault", "focus"]);
  });

  it("only stops the default when the opener is gone", () => {
    const calls: string[] = [];
    returnFocusTo(null)({
      preventDefault: () => {
        calls.push("preventDefault");
      },
    });
    expect(calls).toStrictEqual(["preventDefault"]);
  });
});
