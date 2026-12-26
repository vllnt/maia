import { EXECUTOR_IDS } from "@maiaos/sdk";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { HostProvider } from "../../../host/index.js";
import { PROJECT } from "../../../testing/fixture-node.js";
import { scriptedReads } from "../../../testing/scripted-reads.js";
import { answerWith } from "../../../testing/scripted-transport.js";
import type {
  Created,
  CreatePreview,
  RoutineDraft,
} from "../operations/index.js";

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
