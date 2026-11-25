import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { NewSessionFields, NODE_DEFAULT, returnFocusTo } from "./dialog";
import {
  FAILED_STEP,
  MESSAGE_REQUIRED,
  type NewSessionDraft,
  newSessionForm,
  PROJECT_REQUIRED,
  type RunState,
  STEP_TEXT,
} from "./form";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const PROJECTS = [
  { id: "project_one", name: "One" },
  { id: "project_two", name: "Two" },
];

const IDLE: RunState = { status: "idle" };

const EMPTY: NewSessionDraft = {
  harnessId: "",
  message: "",
  projectId: "",
  title: "",
};

const FILLED: NewSessionDraft = {
  harnessId: "",
  message: "Fix the build",
  projectId: "project_two",
  title: "Build",
};

const render = ({
  attempted = false,
  draft = EMPTY,
  harnesses,
  held = false,
  state = IDLE,
}: {
  readonly attempted?: boolean;
  readonly draft?: NewSessionDraft;
  readonly harnesses?: readonly {
    readonly id: string;
    readonly label: string;
  }[];
  readonly held?: boolean;
  readonly state?: RunState;
}) =>
  renderToStaticMarkup(
    <NewSessionFields
      draft={draft}
      form={newSessionForm(
        draft,
        {
          ...(harnesses === undefined ? {} : { harnesses }),
          projects: PROJECTS,
        },
        attempted,
      )}
      held={held}
      onCancel={ignore}
      onChange={ignore}
      onOpen={ignore}
      onSend={ignore}
      projects={PROJECTS}
      state={state}
    />,
  );

describe("the New Session fields", () => {
  it("lists the Projects the app read, with none chosen, a labelled message and title, and Start Session", () => {
    const markup = render({});
    expect(markup).toContain('<option value="project_one">One</option>');
    expect(markup).toContain('<option value="project_two">Two</option>');
    expect(markup).toMatch(
      /<option disabled="" value=""[^>]*>Choose a Project/u,
    );
    expect(markup).toContain(">First message</label>");
    expect(markup).toMatch(/<textarea[^>]*required=""/u);
    expect(markup).toContain(">Title</label>");
    expect(markup).toContain(">Start Session</button>");
    expect(markup).not.toContain('role="alert"');
  });

  it("shows a missing Project and message only once the person pressed Start Session", () => {
    const before = render({});
    expect(before).not.toContain(PROJECT_REQUIRED);
    expect(before).not.toContain(MESSAGE_REQUIRED);
    const markup = render({ attempted: true });
    expect(markup).toContain(PROJECT_REQUIRED);
    expect(markup).toContain(MESSAGE_REQUIRED);
    expect(markup).toContain('aria-invalid="true"');
  });

  it("shows a title past the limit at once", () => {
    const markup = render({
      draft: { ...FILLED, title: "a".repeat(81) },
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
});

describe("the New Session run", () => {
  it("names the step in flight, holds the fields and keeps the button from a second press", () => {
    const markup = render({
      draft: FILLED,
      held: true,
      state: { status: "running", step: "waiting" },
    });
    expect(markup).toMatch(
      /role="status"[^>]*>[\s\S]*Waiting for the Session to run…/u,
    );
    expect(markup).toContain(STEP_TEXT.waiting);
    expect(markup).toContain('aria-disabled="true"');
    expect(markup).toContain(">Starting…</button>");
    expect(markup).toMatch(/<textarea[^>]*disabled=""[^>]*>Fix the build/u);
    expect(markup).toMatch(/<input[^>]*disabled=""/u);
    expect(markup.match(/<select[^>]*disabled=""/gu)).toHaveLength(1);
  });

  it("keeps the input, names the failed step and shows the Node's words, with Retry", () => {
    const markup = render({
      draft: FILLED,
      state: {
        failure: {
          step: FAILED_STEP["session.create"],
          text: "The harness-a executor is not registered on this node.",
        },
        status: "failed",
      },
    });
    expect(markup).toContain('value="Build"');
    expect(markup).toMatch(/<textarea[^>]*>Fix the build<\/textarea>/u);
    expect(markup).toContain(
      '<option value="project_two" selected="">Two</option>',
    );
    expect(markup).toMatch(
      /role="alert"[^>]*>[\s\S]*Creating the Session failed\.[\s\S]*The harness-a executor is not registered on this node\./u,
    );
    expect(markup).toContain(">Retry</button>");
    expect(markup).not.toContain("The Session exists.");
    expect(markup).not.toMatch(/<(?:input|select|textarea)[^>]*disabled=""/u);
  });

  it("says the Session exists, links to it and holds the fields when a later step failed", () => {
    const markup = render({
      draft: FILLED,
      held: true,
      state: {
        failure: {
          session: { projectId: "project_two", sessionId: "session_one" },
          step: FAILED_STEP["turn.send"],
          text: "The panel role may not send turns.",
        },
        status: "failed",
      },
    });
    expect(markup).toContain("Sending the first message failed.");
    expect(markup).toContain("The Session exists.");
    expect(markup).toMatch(
      /<a[^>]*href="\/sessions\?project=project_two&amp;session=session_one"[^>]*>Open the Session<\/a>/u,
    );
    expect(markup).toContain("the Node makes no second");
    expect(markup).toMatch(/<textarea[^>]*disabled=""/u);
    expect(markup).toContain(">Retry</button>");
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
