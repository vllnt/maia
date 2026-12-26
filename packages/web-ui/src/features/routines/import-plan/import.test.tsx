import { EXECUTOR_IDS, type Routine } from "@maiaos/sdk";
import { Effect } from "effect";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { HostProvider } from "../../../host/index.js";
import { makeRoutine, PROJECT } from "../../../testing/fixture-node.js";
import { scriptedReads } from "../../../testing/scripted-reads.js";
import { answerWith } from "../../../testing/scripted-transport.js";

import {
  choose,
  ImportRoutinesScreen,
  PlanList,
  type Selection,
} from "./import.js";
import { liveRoutines, planOf, readChosen } from "./import-plan.js";

const NAME = "host-health-digest";

const buttons = (html: string): readonly (readonly [string, boolean])[] =>
  [...html.matchAll(/<button([^>]*)>([^<]*)<\/button>/gu)].map(
    ([, attributes = "", name = ""]) => [name, attributes.includes("disabled")],
  );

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
