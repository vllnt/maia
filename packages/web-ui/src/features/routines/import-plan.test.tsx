import { EXECUTOR_IDS, MAX_ROUTINE_PAGE_SIZE, type Routine } from "@maiaos/sdk";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { Fault } from "../../host/index.js";
import { makeRoutine, PROJECT } from "../../testing/fixture-node.js";
import { scriptedReads } from "../../testing/scripted-reads.js";
import { answerWith, type Reply } from "../../testing/scripted-transport.js";

import {
  type ChosenFile,
  holdsDefinition,
  type LiveRoutine,
  liveRoutines,
  MAX_ROUTINE_FILES,
  type PlanEntry,
  planOf,
  readChosen,
} from "./import-plan.js";
import type { RoutineDraft } from "./operations.js";
import { MAX_FILE_BYTES } from "./portable.js";

const NAME = "host-health-digest";
const PROMPT = `${NAME}.md`;
const NODE = "Local Node";
const OPTIONS = { nodeLabel: NODE, projectId: PROJECT };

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
    prompt_file: PROMPT,
    schedule: { times: ["07:30", "19:30"] },
    schema: "vllnt.routine/v1",
    ...members,
  });

const files = (...chosen: readonly ChosenFile[]): readonly ChosenFile[] =>
  chosen;
const routineFile = (text = routineJson(), name = `${NAME}.json`) => ({
  name,
  text,
});
const promptFile = (text = "Report anything that needs a person.\n") => ({
  name: PROMPT,
  text,
});

const planned = (chosen: readonly ChosenFile[]): readonly PlanEntry[] =>
  Effect.runSync(planOf(chosen, OPTIONS));

const only = (entries: readonly PlanEntry[]): PlanEntry => {
  const [entry] = entries;
  if (entry === undefined || entries.length !== 1)
    throw new Error("The plan should hold one entry.");
  return entry;
};

const refusalOf = (entry: PlanEntry | undefined) => {
  if (entry?.kind !== "refused")
    throw new Error("The entry should be refused.");
  return entry.refusal;
};

describe("the plan of the chosen files", () => {
  it("maps a routine file and the prompt file it names onto a draft", () => {
    const entry = only(planned(files(routineFile(), promptFile())));
    if (entry.kind !== "ready") throw new Error("The entry should be ready.");
    expect(entry.file).toBe(`${NAME}.json`);
    expect(entry.name).toBe(NAME);
    expect(entry.mapped.draft).toEqual({
      name: NAME,
      schedule: { expression: "30 7,19 * * *", timezone: "Europe/Paris" },
      template: {
        executor: EXECUTOR_IDS.claudeCode,
        projectId: PROJECT,
        prompt:
          "Summarize the health of this host.\n\nReport anything that needs a person.",
      },
    });
    expect(entry.mapped.ignored).toContain("engine.model");
  });

  it("lists one entry per .json file, in the order chosen, and none for a prompt file", () => {
    const entries = planned(
      files(
        promptFile(),
        routineFile(routineJson({ id: "b-routine" }), "b-routine.json"),
        routineFile(),
      ),
    );
    expect(entries.map(({ file }) => file)).toEqual([
      "b-routine.json",
      `${NAME}.json`,
    ]);
    expect(entries.map(({ kind }) => kind)).toEqual(["ready", "ready"]);
  });
});

describe("the refusals of the plan", () => {
  it("refuses a routine file whose prompt file was not selected, naming that file", () => {
    const { code, message } = refusalOf(only(planned(files(routineFile()))));
    expect(code).toBe("prompt_missing");
    expect(message).toContain(PROMPT);
  });

  it("refuses a routine file whose prompt file could not be read", () => {
    const entry = only(planned(files(routineFile(), { name: PROMPT })));
    expect(refusalOf(entry).code).toBe("prompt_missing");
  });

  it("refuses a routine file that could not be read, without a prompt lookup", () => {
    const entry = only(planned(files({ name: `${NAME}.json` }, promptFile())));
    expect(refusalOf(entry)).toEqual({
      code: "file_invalid",
      message: `The file must be UTF-8 text of at most ${String(MAX_FILE_BYTES)} bytes.`,
    });
  });

  it("refuses a file that is not JSON by its name, keeping the file's content out of the message", () => {
    const entry = only(
      planned(
        files(routineFile('{ "key_file": "/path/to/key" '), promptFile()),
      ),
    );
    expect(entry.name).toBe(NAME);
    expect(refusalOf(entry).message).toBe("The file is not valid JSON.");
  });

  it("imports a routine for any host and for the host that is this Node", () => {
    expect(
      planned(files(routineFile(), promptFile())).map(({ kind }) => kind),
    ).toEqual(["ready"]);
    const named = routineFile(routineJson({ host: NODE }));
    expect(planned(files(named, promptFile())).map(({ kind }) => kind)).toEqual(
      ["ready"],
    );
  });

  it("refuses a routine that runs on another host, naming the host", () => {
    const entry = only(
      planned(
        files(routineFile(routineJson({ host: "node-b" })), promptFile()),
      ),
    );
    expect(refusalOf(entry)).toEqual({
      code: "host_mismatch",
      message:
        "Runs on host node-b; import it on that Node or set host to any.",
    });
  });
});

describe("what the plan maps and limits", () => {
  it("maps an event schedule, a disabled routine and the other engine", () => {
    const entry = only(
      planned(
        files(
          routineFile(
            routineJson({
              enabled: false,
              engine: {
                cli: "codex",
                effort: "low",
                key_file: "/path/to/key",
                model: "model-y",
              },
              schedule: { event: "session.completed" },
            }),
          ),
          promptFile(),
        ),
      ),
    );
    if (entry.kind !== "ready") throw new Error("The entry should be ready.");
    const { draft } = entry.mapped;
    expect(draft.schedule).toEqual({ event: "session.completed" });
    expect(draft.paused).toBe(true);
    expect(draft.template.executor).toBe(EXECUTOR_IDS.codex);
  });

  it("refuses the routine files past the limit of one import", () => {
    const names = Array.from(
      { length: MAX_ROUTINE_FILES + 1 },
      (_unused, index) => `routine-${String(index).padStart(2, "0")}`,
    );
    const entries = planned(
      files(
        promptFile(),
        ...names.map((name) =>
          routineFile(routineJson({ id: name }), `${name}.json`),
        ),
      ),
    );
    expect(entries).toHaveLength(MAX_ROUTINE_FILES + 1);
    expect(entries.slice(0, MAX_ROUTINE_FILES).map(({ kind }) => kind)).toEqual(
      Array.from({ length: MAX_ROUTINE_FILES }, () => "ready"),
    );
    expect(refusalOf(entries[MAX_ROUTINE_FILES]).message).toContain(
      `at most ${String(MAX_ROUTINE_FILES)} routine files`,
    );
  });
});

describe("reading the chosen files", () => {
  it("reads the text of each file in order", async () => {
    const read = await Effect.runPromise(
      readChosen([
        new File(["first"], "a.md"),
        new File(['{"id":"b"}'], "b.json"),
      ]),
    );
    expect(read).toEqual([
      { name: "a.md", text: "first" },
      { name: "b.json", text: '{"id":"b"}' },
    ]);
  });

  it("gives no text for a file over the size limit", async () => {
    const read = await Effect.runPromise(
      readChosen([new File([new Uint8Array(MAX_FILE_BYTES + 1)], "big.json")]),
    );
    expect(read).toEqual([{ name: "big.json" }]);
  });
});

const pausedRoutine = (value: number): Routine => {
  const { nextFireAt: _fires, ...routine } = makeRoutine(value);
  return { ...routine, state: "paused" };
};

const stateOf = (parameters: unknown): unknown =>
  parameters !== null && typeof parameters === "object"
    ? Reflect.get(parameters, "state")
    : undefined;

const cursorOf = (parameters: unknown): unknown =>
  parameters !== null && typeof parameters === "object"
    ? Reflect.get(parameters, "afterCursor")
    : undefined;

describe("the Routines a Project holds", () => {
  it("lists the active and the paused Routines of the Project by name, and nothing disabled", async () => {
    const { client, requests } = scriptedReads(
      answerWith({
        "routine.list": (parameters) => ({
          result: {
            items: [
              stateOf(parameters) === "paused"
                ? pausedRoutine(2)
                : makeRoutine(1),
            ],
            method: "routine.list",
          },
        }),
      }),
    );
    const held = await Effect.runPromise(liveRoutines(client, PROJECT));
    expect([...held.keys()].sort()).toEqual(["Routine 1", "Routine 2"]);
    expect(held.get("Routine 1")?.schedule).toEqual(makeRoutine(1).schedule);
    expect(held.get("Routine 1")?.template).toEqual(makeRoutine(1).template);
    expect(requests.map(({ method }) => method)).toEqual([
      "routine.list",
      "routine.list",
    ]);
    expect(requests.map(({ parameters }) => parameters)).toEqual([
      { limit: MAX_ROUTINE_PAGE_SIZE, projectId: PROJECT, state: "active" },
      { limit: MAX_ROUTINE_PAGE_SIZE, projectId: PROJECT, state: "paused" },
    ]);
  });

  it("reads every page of a state, following the cursor the Node names", async () => {
    const cursor = `routine_${"9".repeat(32)}`;
    const { client, requests } = scriptedReads(
      answerWith({
        "routine.list": (parameters) => {
          if (stateOf(parameters) === "paused")
            return { result: { items: [], method: "routine.list" } };
          return cursorOf(parameters) === cursor
            ? {
                result: { items: [makeRoutine(2)], method: "routine.list" },
              }
            : {
                result: {
                  items: [makeRoutine(1)],
                  method: "routine.list",
                  nextCursor: cursor,
                },
              };
        },
      }),
    );
    const held = await Effect.runPromise(liveRoutines(client, PROJECT));
    expect([...held.keys()].sort()).toEqual(["Routine 1", "Routine 2"]);
    expect(requests.map(({ parameters }) => parameters)).toEqual([
      { limit: MAX_ROUTINE_PAGE_SIZE, projectId: PROJECT, state: "active" },
      {
        afterCursor: cursor,
        limit: MAX_ROUTINE_PAGE_SIZE,
        projectId: PROJECT,
        state: "active",
      },
      { limit: MAX_ROUTINE_PAGE_SIZE, projectId: PROJECT, state: "paused" },
    ]);
  });
});

describe("the Routines a Project holds, when the Node never ends the list", () => {
  it("stops after 20 pages of a state when the Node keeps naming a cursor", async () => {
    const cursor = `routine_${"9".repeat(32)}`;
    const { client, requests } = scriptedReads(
      answerWith({
        "routine.list": (parameters) =>
          stateOf(parameters) === "paused"
            ? { result: { items: [], method: "routine.list" } }
            : {
                result: {
                  items: [makeRoutine(1)],
                  method: "routine.list",
                  nextCursor: cursor,
                },
              },
      }),
    );
    const held = await Effect.runPromise(liveRoutines(client, PROJECT));
    expect([...held.keys()]).toEqual(["Routine 1"]);
    expect(
      requests.filter(({ parameters }) => stateOf(parameters) === "active"),
    ).toHaveLength(20);
  });
});

describe("the Routines a Project holds, when the Node cannot answer", () => {
  const FAULTS: readonly (readonly [Reply, Fault])[] = [
    [{ refusal: "role_denied" }, "denied"],
    [{ refusal: "unsupported_method" }, "unavailable"],
    [{ silence: true }, "offline"],
  ];

  it.each(FAULTS)(
    "fails as %j with the screen's word %s",
    async (reply, fault) => {
      const { client } = scriptedReads(() => reply);
      expect(
        await Effect.runPromise(Effect.flip(liveRoutines(client, PROJECT))),
      ).toBe(fault);
    },
  );
});

const DRAFT: RoutineDraft = {
  name: NAME,
  schedule: { expression: "30 7,19 * * *", timezone: "Europe/Paris" },
  template: {
    executor: EXECUTOR_IDS.claudeCode,
    projectId: PROJECT,
    prompt: "Summarize the health of this host.",
  },
};

const heldAs = (draft: RoutineDraft): LiveRoutine => ({
  schedule: draft.schedule,
  template: { ...draft.template },
});

describe("whether a Routine already holds a definition", () => {
  it("holds it when the schedule and the template are the same, and an absent mode is new", () => {
    const live = heldAs(DRAFT);
    expect(holdsDefinition(live, DRAFT)).toBe(true);
    expect(
      holdsDefinition(
        { ...live, template: { ...live.template, mode: "new" } },
        DRAFT,
      ),
    ).toBe(true);
  });

  it("holds an event schedule by its kind", () => {
    const event = { ...DRAFT, schedule: { event: "session.stopped" } };
    expect(holdsDefinition(heldAs(event), event)).toBe(true);
    expect(
      holdsDefinition(heldAs(event), {
        ...event,
        schedule: { event: "session.completed" },
      }),
    ).toBe(false);
  });

  const DIFFERENCES: readonly (readonly [string, Partial<RoutineDraft>])[] = [
    [
      "the expression",
      { schedule: { expression: "0 9 * * *", timezone: "Europe/Paris" } },
    ],
    [
      "the time zone",
      { schedule: { expression: "30 7,19 * * *", timezone: "UTC" } },
    ],
    ["the kind of schedule", { schedule: { event: "session.stopped" } }],
    [
      "the prompt",
      { template: { ...DRAFT.template, prompt: "Something else." } },
    ],
    [
      "the executor",
      { template: { ...DRAFT.template, executor: EXECUTOR_IDS.codex } },
    ],
    [
      "a Connection the live Routine lacks",
      { template: { ...DRAFT.template, connectionId: "connection_01" } },
    ],
  ];

  it.each(DIFFERENCES)("does not hold it when %s differs", (_what, change) => {
    expect(holdsDefinition(heldAs(DRAFT), { ...DRAFT, ...change })).toBe(false);
  });

  it("does not hold it when the live Routine continues an Agent's Session", () => {
    const live = heldAs(DRAFT);
    expect(
      holdsDefinition(
        { ...live, template: { ...live.template, mode: "continue" } },
        DRAFT,
      ),
    ).toBe(false);
  });

  it("ignores the state the file asks for", () => {
    expect(holdsDefinition(heldAs(DRAFT), { ...DRAFT, paused: true })).toBe(
      true,
    );
  });
});
