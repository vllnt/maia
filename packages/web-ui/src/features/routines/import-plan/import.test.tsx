import { EXECUTOR_IDS, type Routine } from "@maiaos/sdk";
import { Effect } from "effect";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { HostProvider } from "../../../host/index.js";
import { makeRoutine, PROJECT } from "../../../testing/fixture-node.js";
import { scriptedReads } from "../../../testing/scripted-reads.js";
import { answerWith } from "../../../testing/scripted-transport.js";
import type {
  Created,
  CreatePreview,
  RoutineDraft,
} from "../operations/index.js";

import {
  choose,
  ImportRoutinesScreen,
  PlanList,
  type Selection,
} from "./import.js";
import { liveRoutines, planOf, readChosen } from "./import-plan.js";
import {
  ImportAction,
  ImportControls,
  type ImportHandle,
} from "./import-row.js";

const NAME = "host-health-digest";

const DRAFT: RoutineDraft = {
  name: NAME,
  paused: true,
  schedule: { expression: "30 7,19 * * *", timezone: "Europe/Paris" },
  template: {
    executor: EXECUTOR_IDS.claudeCode,
    projectId: PROJECT,
    prompt: "Summarize the health of this host.",
  },
};

const PREVIEW: CreatePreview = {
  expiresAt: "2026-11-23T10:15:00.000Z",
  inputDigest: `sha256:${"a".repeat(64)}`,
  method: "routine.create.preview",
  name: NAME,
  nextFires: ["2026-11-24T07:30:00.000Z", "2026-11-24T19:30:00.000Z"],
  proof: "p".repeat(43),
  routineId: `routine_${"1".repeat(32)}`,
  schedule: { expression: "30 7,19 * * *", timezone: "Europe/Paris" },
};

const CREATED: Created = {
  delivery: "new",
  method: "routine.create.confirm",
  routine: { id: PREVIEW.routineId, name: NAME, state: "paused" },
};

const handle = (state: ImportHandle["state"]): ImportHandle => ({
  confirm: vi.fn(),
  reset: vi.fn(),
  retry: vi.fn(),
  start: vi.fn(),
  state,
});

const controls = (state: ImportHandle["state"]): string =>
  renderToStaticMarkup(<ImportControls draft={DRAFT} handle={handle(state)} />);

const buttons = (html: string): readonly (readonly [string, boolean])[] =>
  [...html.matchAll(/<button([^>]*)>([^<]*)<\/button>/gu)].map(
    ([, attributes = "", name = ""]) => [name, attributes.includes("disabled")],
  );

const status = (html: string): string =>
  /<p aria-live="polite"[^>]*>([^<]*)<\/p>/u.exec(html)?.[1] ?? "";

const statusAttributes = (html: string): string =>
  /<p aria-live="polite"([^>]*)>/u.exec(html)?.[1] ?? "";

describe("the control of one import", () => {
  it("offers the import and says nothing before it starts", () => {
    const html = controls({ status: "idle" });
    expect(buttons(html)).toEqual([[`Import ${NAME}`, false]]);
    expect(status(html)).toBe("");
    expect(html).toContain('aria-live="polite"');
  });

  it("disables the import while the preview is in flight", () => {
    const html = controls({ status: "previewing" });
    expect(buttons(html)).toEqual([[`Import ${NAME}`, true]]);
    expect(status(html)).toBe(`Previewing ${NAME}…`);
  });

  it("shows the next fires and asks for the confirmation", () => {
    const html = controls({ preview: PREVIEW, status: "previewed" });
    expect(html).toContain('aria-label="Next fires"');
    expect(html).toContain(
      '<time dateTime="2026-11-24T07:30:00.000Z">2026-11-24 07:30 UTC</time>',
    );
    expect(buttons(html)).toEqual([[`Confirm import of ${NAME}`, false]]);
    expect(status(html)).toContain(`Preview ready for ${NAME}`);
  });

  it("names the event of an event schedule where it has no next fires", () => {
    const html = controls({
      preview: {
        ...PREVIEW,
        nextFires: [],
        schedule: { event: "session.completed" },
      },
      status: "previewed",
    });
    expect(html).not.toContain("Next fires");
    expect(html).toContain("session.completed event");
  });

  it("disables the confirmation while it is in flight", () => {
    const html = controls({ preview: PREVIEW, status: "confirming" });
    expect(buttons(html)).toEqual([[`Confirm import of ${NAME}`, true]]);
    expect(status(html)).toBe(`Importing ${NAME}…`);
  });

  it("says what the Node created, in its state, and offers nothing more", () => {
    const html = controls({ receipt: CREATED, status: "done" });
    expect(buttons(html)).toEqual([]);
    expect(status(html)).toBe(`Imported ${NAME} (paused)`);
  });
});

describe("where focus goes when the state of an import changes", () => {
  it("lets the status line take focus when the state offers no button", () => {
    expect(
      statusAttributes(controls({ receipt: CREATED, status: "done" })),
    ).toContain('tabindex="-1"');
    expect(
      statusAttributes(
        controls({ reason: "denied", stage: "preview", status: "failed" }),
      ),
    ).toContain('tabindex="-1"');
  });

  it("leaves the status line out of the tab order while a button is offered", () => {
    [
      controls({ status: "idle" }),
      controls({ preview: PREVIEW, status: "previewed" }),
      controls({ reason: "offline", stage: "confirm", status: "failed" }),
    ].forEach((html) => {
      expect(statusAttributes(html)).not.toContain("tabindex");
    });
  });
});

describe("the failure of one import", () => {
  it("offers a retry after an unanswered request and says it is safe", () => {
    const html = controls({
      reason: "offline",
      stage: "confirm",
      status: "failed",
    });
    expect(buttons(html)).toEqual([[`Retry import of ${NAME}`, false]]);
    expect(status(html)).toContain("Retrying is safe");
  });

  it("offers a new import after a conflict, such as an expired preview", () => {
    const html = controls({
      reason: "conflict",
      stage: "confirm",
      status: "failed",
    });
    expect(buttons(html)).toEqual([[`Import ${NAME}`, false]]);
    expect(status(html)).toContain("preview expired");
  });

  const REFUSALS: readonly ("denied" | "unavailable")[] = [
    "denied",
    "unavailable",
  ];

  it.each(REFUSALS)("offers no button after a %s refusal", (reason) => {
    const html = controls({ reason, stage: "preview", status: "failed" });
    expect(buttons(html)).toEqual([]);
    expect(status(html)).not.toBe("");
  });

  it("words a schedule the Node refuses and shows no code it does not know", () => {
    const refused = controls({
      code: "routine_schedule_invalid",
      reason: "invalid",
      stage: "preview",
      status: "failed",
    });
    expect(status(refused)).toBe("The Node does not accept this schedule.");
    const unknown = controls({
      code: "mystery_code",
      reason: "unknown",
      stage: "confirm",
      status: "failed",
    });
    expect(status(unknown)).toBe(`The Node could not import ${NAME}.`);
  });
});

describe("the start of one import", () => {
  it("renders the import control of a plan row in its host", () => {
    const { host } = scriptedReads(answerWith({}));
    const html = renderToStaticMarkup(
      <HostProvider value={host}>
        <ImportAction draft={DRAFT} />
      </HostProvider>,
    );
    expect(buttons(html)).toEqual([[`Import ${NAME}`, false]]);
  });
});

const routineJson = (members: Record<string, unknown> = {}): string =>
  JSON.stringify({
    engine: {
      base_url: "https://gateway.example",
      cli: "claude",
      effort: "high",
      key_file: "/path/to/key",
      model: "model-x",
    },
    goal: "Summarize the health of this host.",
    host: "any",
    id: NAME,
    prompt_file: `${NAME}.md`,
    schedule: { times: ["07:30", "19:30"] },
    schema: "vllnt.routine/v1",
    ...members,
  });

const SELECTED = [
  new File([routineJson()], `${NAME}.json`),
  new File(["Report anything that needs a person."], `${NAME}.md`),
  new File(
    [routineJson({ id: "disk-report", prompt_file: "disk-report.md" })],
    "disk-report.json",
  ),
  new File(["Check the disks."], "disk-report.md"),
  new File(
    [routineJson({ id: "weekly-digest", prompt_file: "weekly-digest.md" })],
    "weekly-digest.json",
  ),
  new File(["Report anything that needs a person."], "weekly-digest.md"),
  new File(
    [routineJson({ id: "needs-prompt", prompt_file: "needs-prompt.md" })],
    "needs-prompt.json",
  ),
  new File(
    [routineJson({ host: "node-b", id: "other-host" })],
    "other-host.json",
  ),
];

const DIFFERENT: Routine = { ...makeRoutine(1), name: "disk-report" };

const SAME: Routine = {
  ...makeRoutine(2),
  name: "weekly-digest",
  schedule: { expression: "30 7,19 * * *", timezone: "Europe/Paris" },
  template: {
    executor: EXECUTOR_IDS.claudeCode,
    projectId: PROJECT,
    prompt:
      "Summarize the health of this host.\n\nReport anything that needs a person.",
  },
};

const scripted = scriptedReads(
  answerWith({
    "routine.list": (parameters) => ({
      result: {
        items:
          typeof parameters === "object" &&
          parameters !== null &&
          "state" in parameters &&
          parameters.state === "active"
            ? [DIFFERENT, SAME]
            : [],
        method: "routine.list",
      },
    }),
  }),
);

const html = async (): Promise<string> => {
  const entries = await Effect.runPromise(
    readChosen(SELECTED).pipe(
      Effect.flatMap((chosen) =>
        planOf(chosen, {
          nodeLabel: scripted.host.identity.label,
          projectId: PROJECT,
        }),
      ),
    ),
  );
  const live = await Effect.runPromise(liveRoutines(scripted.client, PROJECT));
  return renderToStaticMarkup(
    <HostProvider value={scripted.host}>
      <PlanList entries={entries} live={live} />
    </HostProvider>,
  );
};

describe("the plan of an import, read from the files and a scripted Node", () => {
  it("shows each routine file with its facts and an import control", async () => {
    const page = await html();
    expect(page).toContain(`<h2>${NAME}.json</h2>`);
    expect(page).toContain("30 7,19 * * * (Europe/Paris)");
    expect(page).toContain(EXECUTOR_IDS.claudeCode);
    expect(page).toContain("Active");
    expect(page).toContain("engine.model, engine.effort");
    expect(buttons(page).map(([name]) => name)).toContain(`Import ${NAME}`);
  });

  it("says why a file cannot import, and gives it no control", async () => {
    const page = await html();
    expect(page).toContain("Cannot import (prompt_missing)");
    expect(page).toContain("needs-prompt.md");
    expect(page).toContain("Cannot import (host_mismatch)");
    expect(page).toContain(
      "Runs on host node-b; import it on that Node or set host to any.",
    );
    expect(buttons(page).map(([name]) => name)).toEqual([`Import ${NAME}`]);
  });

  it("never shows a credential of a file", async () => {
    const page = await html();
    expect(page).not.toContain("/path/to/key");
    expect(page).not.toContain("gateway.example");
  });

  it("asks for a routine file when none is among the selection", () => {
    const page = renderToStaticMarkup(
      <HostProvider value={scripted.host}>
        <PlanList entries={[]} live={new Map()} />
      </HostProvider>,
    );
    expect(page).toContain("Select at least one routine .json file.");
  });
});

describe("what an import does with a name the Node holds", () => {
  it("marks a routine the Project holds with the same definition as unchanged, and gives it no import control", async () => {
    const page = await html();
    expect(page).toContain("Already on this Node (unchanged)");
    expect(buttons(page).map(([name]) => name)).not.toContain(
      "Import weekly-digest",
    );
  });

  it("says another definition holds the name, and gives the file no import control", async () => {
    const page = await html();
    expect(page).toContain(
      "A different Routine named disk-report is on this Node; disable it, then import again.",
    );
    expect(page.match(/Already on this Node/gu)).toHaveLength(1);
    expect(buttons(page).map(([name]) => name)).not.toContain(
      "Import disk-report",
    );
  });
});

describe("how an import words a schedule", () => {
  it("words an event schedule as the Routines list does", async () => {
    const chosen = await Effect.runPromise(
      readChosen([
        new File(
          [routineJson({ schedule: { event: "session.completed" } })],
          `${NAME}.json`,
        ),
        new File(["Report."], `${NAME}.md`),
      ]),
    );
    const entries = await Effect.runPromise(
      planOf(chosen, { nodeLabel: "Local Node", projectId: PROJECT }),
    );
    const page = renderToStaticMarkup(
      <HostProvider value={scripted.host}>
        <PlanList entries={entries} live={new Map()} />
      </HostProvider>,
    );
    expect(page).toContain("On event session.completed");
  });
});

const FILE = (): File => new File(["{}"], `${NAME}.json`);

describe("the choice of files", () => {
  const NONE: Selection = { files: [], number: 0 };

  it("numbers each choice, so the same file chosen again is a new choice", () => {
    const first = choose(NONE, [FILE()]);
    const second = choose(first, [FILE()]);
    expect(first.number).not.toBe(NONE.number);
    expect(second.number).not.toBe(first.number);
    expect(second.files.map(({ name }) => name)).toEqual([`${NAME}.json`]);
  });
});

describe("the Import routines screen", () => {
  it("has one h1, reads the Projects first and shows no file control before them", () => {
    const { host } = scriptedReads(answerWith({}));
    const page = renderToStaticMarkup(
      <HostProvider value={host}>
        <ImportRoutinesScreen />
      </HostProvider>,
    );
    expect(page.match(/<h1>/gu)).toHaveLength(1);
    expect(page).toContain("<h1>Import routines</h1>");
    expect(page).toContain("Loading Projects…");
    expect(page).not.toContain('type="file"');
  });
});
