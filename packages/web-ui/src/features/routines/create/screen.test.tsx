import { EXECUTOR_IDS, MAX_AGENT_PAGE_SIZE } from "@maiaos/sdk";
import { Effect } from "effect";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { CommandCall } from "../../../command/index.js";
import { HostProvider } from "../../../host/index.js";
import {
  agentId,
  answerFrom,
  FIXTURE_NODE,
  makeAgent,
  PROJECT as NODE_PROJECT,
} from "../../../testing/fixture-node.js";
import { scriptedReads } from "../../../testing/scripted-reads.js";
import { answerWith } from "../../../testing/scripted-transport.js";
import {
  type CreatePreview,
  type RoutineDraft,
  type RoutineForm,
  validateDraft,
} from "../operations/index.js";

import {
  agentChoicesOf,
  CreateRoutineScreen,
  routineCreateRun,
} from "./screen.js";
import {
  CREATED,
  CRON_FORM,
  CRON_PREVIEW,
  EVENT_FORM,
  EVENT_PREVIEW,
  view,
} from "./testing/fixture.js";

const PROJECT = "project_one";

const ONCE_PREVIEW: CreatePreview = {
  ...CRON_PREVIEW,
  nextFires: ["2026-12-05T09:00:00.000Z"],
  schedule: { at: "2026-12-05T09:00:00.000Z" },
};

const INTERVAL_PREVIEW: CreatePreview = {
  ...CRON_PREVIEW,
  nextFires: [
    "2026-12-01T06:00:00.000Z",
    "2026-12-01T07:30:00.000Z",
    "2026-12-01T09:00:00.000Z",
  ],
  schedule: { everyMinutes: 90, startsAt: "2026-12-01T06:00:00.000Z" },
};

const CALL: CommandCall = {
  commandId: "command_test",
  options: { messageId: "panel_test", signal: new AbortController().signal },
};

const draftOf = (form: RoutineForm): RoutineDraft => {
  const result = validateDraft(form, PROJECT);
  if (!result.ok) throw new Error("The form should validate.");
  return result.draft;
};

describe("the New routine screen", () => {
  it("has one h1 and reads the Projects before it shows the form", () => {
    const { host } = scriptedReads(answerWith({}));
    const html = renderToStaticMarkup(
      <HostProvider value={host}>
        <CreateRoutineScreen />
      </HostProvider>,
    );
    expect(html.match(/<h1>/gu)).toHaveLength(1);
    expect(html).toContain("<h1>New routine</h1>");
    expect(html).toContain("Loading Projects…");
  });
});

const nodeFor = (preview: CreatePreview) =>
  scriptedReads(
    answerWith({
      "routine.create.confirm": { result: CREATED },
      "routine.create.preview": { result: preview },
    }),
  );

const TEMPLATE = {
  executor: EXECUTOR_IDS.claudeCode,
  projectId: PROJECT,
  prompt: "Summarize the open issues.",
};

describe("the preview request", () => {
  it("sends the schedule, the template and the command ID", async () => {
    const { request, requests } = nodeFor(CRON_PREVIEW);
    const preview = await routineCreateRun(request).preview(
      draftOf(CRON_FORM),
      CALL,
    );
    expect(preview).toEqual(CRON_PREVIEW);
    expect(requests).toEqual([
      {
        messageId: "panel_test",
        method: "routine.create.preview",
        parameters: {
          commandId: "command_test",
          name: "Morning digest",
          schedule: { expression: "0 9 * * 1-5", timezone: "UTC" },
          template: TEMPLATE,
        },
      },
    ]);
  });

  it("sends an event schedule and reads back a preview with no next fires", async () => {
    const { request, requests } = nodeFor(EVENT_PREVIEW);
    const preview = await routineCreateRun(request).preview(
      draftOf(EVENT_FORM),
      CALL,
    );
    expect(requests[0]?.parameters).toMatchObject({
      schedule: { event: "session.stopped" },
    });
    expect(preview.nextFires).toEqual([]);
    expect("event" in preview.schedule).toBe(true);
  });

  it("sends an Agent's template with its target and no executor", async () => {
    const { request, requests } = nodeFor(CRON_PREVIEW);
    await routineCreateRun(request).preview(
      draftOf({ ...CRON_FORM, agentId: agentId(1), mode: "continue" }),
      CALL,
    );
    expect(requests[0]?.parameters).toStrictEqual({
      commandId: "command_test",
      name: "Morning digest",
      schedule: { expression: "0 9 * * 1-5", timezone: "UTC" },
      template: {
        agentId: agentId(1),
        mode: "continue",
        projectId: PROJECT,
        prompt: "Summarize the open issues.",
      },
    });
  });

  it("rejects when the Node refuses the schedule", async () => {
    const { request } = scriptedReads(
      answerWith({
        "routine.create.preview": { refusal: "routine_schedule_invalid" },
      }),
    );
    await expect(
      routineCreateRun(request).preview(draftOf(CRON_FORM), CALL),
    ).rejects.toThrow();
  });
});

describe("the Agents the form offers", () => {
  it("are the names of the first page of the Project's Agents", async () => {
    const { client, requests } = scriptedReads(
      answerFrom({ ...FIXTURE_NODE, agents: [makeAgent(1), makeAgent(2)] }),
    );
    const choices = await Effect.runPromise(
      agentChoicesOf(client, NODE_PROJECT),
    );
    expect(choices).toEqual({
      agents: [
        { id: agentId(1), name: "Reviewer 1" },
        { id: agentId(2), name: "Reviewer 2" },
      ],
      failed: false,
      projectId: NODE_PROJECT,
    });
    expect(requests.map(({ method }) => method)).toEqual(["agents.list"]);
    expect(requests[0]?.parameters).toEqual({
      limit: MAX_AGENT_PAGE_SIZE,
      projectId: NODE_PROJECT,
    });
  });

  it("leave out a disabled Agent, which the Node refuses as an owner", async () => {
    const disabled = {
      ...makeAgent(2),
      revision: "2",
      state: "disabled" as const,
    };
    const { client } = scriptedReads(
      answerFrom({ ...FIXTURE_NODE, agents: [makeAgent(1), disabled] }),
    );
    const choices = await Effect.runPromise(
      agentChoicesOf(client, NODE_PROJECT),
    );
    expect(choices.agents).toEqual([{ id: agentId(1), name: "Reviewer 1" }]);
  });

  it("are none, and the failure is named, when the read fails", async () => {
    const { client } = scriptedReads(
      answerFrom(FIXTURE_NODE, { "agents.list": "unsupported_method" }),
    );
    await expect(
      Effect.runPromise(agentChoicesOf(client, NODE_PROJECT)),
    ).resolves.toEqual({
      agents: [],
      failed: true,
      projectId: NODE_PROJECT,
    });
  });
});

describe("the confirmation request", () => {
  it("sends the digest and the proof the preview returned, under the command ID of the preview", async () => {
    const { request, requests } = nodeFor(CRON_PREVIEW);
    const run = routineCreateRun(request);
    const draft = draftOf({ ...CRON_FORM, paused: true });
    const created = await run.confirm(
      draft,
      await run.preview(draft, CALL),
      CALL,
    );
    expect(created).toEqual(CREATED);
    expect(requests.map(({ method }) => method)).toEqual([
      "routine.create.preview",
      "routine.create.confirm",
    ]);
    expect(requests[1]?.parameters).toEqual({
      commandId: "command_test",
      inputDigest: CRON_PREVIEW.inputDigest,
      name: "Morning digest",
      paused: true,
      proof: CRON_PREVIEW.proof,
      schedule: { expression: "0 9 * * 1-5", timezone: "UTC" },
      template: TEMPLATE,
    });
  });
});

describe("the preview of a once and an interval schedule", () => {
  it.each([
    [
      "a once Routine by its instant",
      ONCE_PREVIEW,
      "Once at 2026-12-05T09:00:00.000Z",
    ],
    [
      "an interval Routine by its step and start",
      INTERVAL_PREVIEW,
      "Every 90 min from 2026-12-01T06:00:00.000Z",
    ],
  ])("names %s and lists its next fires", (_label, preview, text) => {
    const html = view({ state: { preview, status: "previewed" } });
    expect(html).toContain(text);
    expect(html).toContain('aria-label="Next fires"');
    expect(html.match(/<time /gu)?.length).toBeGreaterThanOrEqual(
      preview.nextFires.length,
    );
  });

  it.each([
    ["a once", ONCE_PREVIEW],
    ["an interval", INTERVAL_PREVIEW],
  ])(
    "reads back a preview of %s schedule unchanged",
    async (_label, wanted) => {
      const { request } = nodeFor(wanted);
      const preview = await routineCreateRun(request).preview(
        draftOf(CRON_FORM),
        CALL,
      );
      expect(preview).toEqual(wanted);
    },
  );
});
