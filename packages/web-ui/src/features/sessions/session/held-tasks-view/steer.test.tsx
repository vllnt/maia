import {
  MAX_TURN_INPUT_BYTES,
  type TurnSteerConfirmResult,
  type TurnSteerPreviewResult,
} from "@maiaos/sdk";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type {
  CommandCall,
  PreviewConfirmState,
} from "../../../../command/index.js";
import { HostProvider } from "../../../../host/index.js";
import { scriptedReads } from "../../../../testing/scripted-reads.js";
import {
  answerWith,
  type Script,
} from "../../../../testing/scripted-transport.js";
import { sendResult } from "../testing/transcript-fixtures.js";

import { steerProblem, steerRun, steerTurn } from "./steer.js";
import { SteerInput, SteerView, type SteerViewProps } from "./steer-view.js";

type Preview = TurnSteerPreviewResult;

type Steered = TurnSteerConfirmResult;

type State = PreviewConfirmState<Preview, Steered>;

const AT = "2026-11-23T10:15:00.000Z";

const PREVIEW: Preview = {
  commandId: "command_steer",
  expectedRevision: "4",
  input: { text: "Use the other API.", type: "text" },
  inputDigest: "a".repeat(64),
  method: "turn.steer.preview",
  path: "native",
  proof: "B".repeat(43),
  turnId: "turn_01",
  validUntil: AT,
};

const RESTART: Preview = { ...PREVIEW, path: "interrupt-restart" };

const SENT = sendResult(PREVIEW.commandId);

const STEERED: Steered = {
  ...SENT,
  method: "turn.steer.confirm",
  path: "native",
  source: { ...SENT.turn, id: "turn_01", state: "interrupted" },
};

const DRAFT = {
  sessionRevision: "4",
  text: "Use the other API.",
  turnId: "turn_01",
};

const CALL: CommandCall = {
  commandId: "command_steer",
  options: { messageId: "panel_test", signal: new AbortController().signal },
};

const view = (overrides: Partial<SteerViewProps> = {}): string =>
  renderToStaticMarkup(
    <SteerView
      initial=""
      onAgain={vi.fn()}
      onBack={vi.fn()}
      onConfirm={vi.fn()}
      onPreview={vi.fn()}
      onRetry={vi.fn()}
      state={{ status: "idle" }}
      {...overrides}
    />,
  );

type ButtonState = "disabled" | "enabled" | "missing";

const buttonState = (html: string, name: string): ButtonState => {
  const attributes = new RegExp(`<button([^>]*)>${name}</button>`, "u").exec(
    html,
  )?.[1];
  if (attributes === undefined) return "missing";
  return attributes.includes("disabled") ? "disabled" : "enabled";
};

const status = (html: string): string =>
  (
    /<p class="steer-status"[^>]*>([^<]*)<\/p>/u.exec(html)?.[1] ?? ""
  ).replaceAll("&#x27;", "'");

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object"
    ? Object.fromEntries(Object.entries(value))
    : {};

/**
 * A Node that answers a steer preview and its confirmation with what the
 * request named. It confirms an interrupt-restart: the interrupted turn, and
 * the new turn under its send's receipt.
 */
const steeringNode = (script: Script = {}) =>
  scriptedReads(
    answerWith({
      "turn.steer.confirm": (parameters) => ({
        result: {
          ...STEERED,
          path: "interrupt-restart",
          receipt: {
            ...STEERED.receipt,
            commandId: record(parameters).commandId,
          },
        },
      }),
      "turn.steer.preview": (parameters) => ({
        result: { ...PREVIEW, ...record(parameters) },
      }),
      ...script,
    }),
  );

describe("the steer requests", () => {
  it("previews the draft against the Session revision the screen read", async () => {
    const { client, requests } = steeringNode();
    const preview = await steerRun(client).preview(DRAFT, CALL);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.parameters).toEqual({
      commandId: "command_steer",
      expectedRevision: "4",
      input: { text: "Use the other API.", type: "text" },
      turnId: "turn_01",
    });
    expect(preview.path).toBe("native");
  });

  it("confirms with exactly what the preview bound, its seal included, under the preview's command ID", async () => {
    const { client, requests } = steeringNode({
      "turn.steer.preview": {
        result: {
          ...PREVIEW,
          inputDigest: "c".repeat(64),
          proof: "D".repeat(43),
        },
      },
    });
    const run = steerRun(client);
    const preview = await run.preview(DRAFT, CALL);
    const steered = await run.confirm(DRAFT, preview, CALL);
    expect(requests[1]?.parameters).toEqual({
      commandId: "command_steer",
      expectedRevision: "4",
      input: { text: "Use the other API.", type: "text" },
      inputDigest: "c".repeat(64),
      proof: "D".repeat(43),
      turnId: "turn_01",
      validUntil: AT,
    });
    expect(steered.turn.id).toBe(SENT.turn.id);
  });
});

describe("the steer text check", () => {
  it("refuses blank text, and text over the limit counted in bytes", () => {
    expect(steerProblem("  \n ")).toBe("Enter what to tell the running turn.");
    expect(steerProblem("a".repeat(MAX_TURN_INPUT_BYTES))).toBeUndefined();
    expect(steerProblem("a".repeat(MAX_TURN_INPUT_BYTES + 1))).toContain(
      `${String(MAX_TURN_INPUT_BYTES + 1)} bytes. The limit is ${String(MAX_TURN_INPUT_BYTES)}`,
    );
    const text = "é".repeat(MAX_TURN_INPUT_BYTES / 2 + 1);
    expect(text.length).toBeLessThan(MAX_TURN_INPUT_BYTES);
    expect(steerProblem(text)).toContain(String(MAX_TURN_INPUT_BYTES + 2));
  });
});

describe("the steer form", () => {
  it("has a labelled field and Preview steer, starts from the text sent last and has no status words yet", () => {
    const html = view({ initial: "Use the other API." });
    const field = /<textarea[^>]*id="([^"]+)"[^>]*>/u.exec(html);
    expect(html).toContain(
      `<label for="${field?.[1] ?? ""}">Steer the running turn</label>`,
    );
    expect(html).toContain("Use the other API.</textarea>");
    expect(buttonState(html, "Preview steer")).toBe("enabled");
    expect(status(html)).toBe("");
  });
});

type ViewCase = {
  readonly buttons?: Readonly<Record<string, ButtonState>>;
  readonly name: string;
  readonly omits?: readonly string[];
  readonly shows?: readonly string[];
  readonly state: State;
  readonly words: string;
};

const FORM: Readonly<Record<string, ButtonState>> = {
  "Confirm steer": "missing",
  "Preview steer": "enabled",
};

const REASONS = [
  "conflict",
  "denied",
  "invalid",
  "offline",
  "unavailable",
  "unknown",
] as const;

const STAGES = ["confirm", "preview"] as const;

const VIEWS: readonly ViewCase[] = [
  {
    buttons: { "Preview steer": "disabled" },
    name: "a preview the Node is making",
    shows: ['<textarea aria-invalid="false" disabled=""'],
    state: { status: "previewing" },
    words: "Asking the Node for a preview…",
  },
  {
    buttons: { "Confirm steer": "enabled", "Edit steer": "enabled" },
    name: "a native preview, with no warning and no field",
    omits: ["Warning", "<textarea"],
    shows: [
      'aria-label="Steer preview"',
      "<dt>Turn</dt><dd>turn_01</dd>",
      '<p class="steer-text">Use the other API.</p>',
      "2026-11-23 10:15 UTC",
      '<p class="steer-path" data-path="native">Delivered into the running turn.</p>',
    ],
    state: { preview: PREVIEW, status: "previewed" },
    words: "Preview ready. Read the path, then confirm the steer.",
  },
  {
    buttons: { "Confirm steer": "enabled" },
    name: "an interrupt-and-restart preview, with the warning",
    omits: ["Delivered into the running turn"],
    shows: [
      'data-path="interrupt-restart"',
      "Warning:",
      "in-flight work is discarded",
    ],
    state: { preview: RESTART, status: "previewed" },
    words: "Preview ready.",
  },
  {
    buttons: { "Confirm steer": "disabled", "Edit steer": "disabled" },
    name: "a confirmation in flight",
    state: { preview: RESTART, status: "confirming" },
    words: "Sending the steer…",
  },
  {
    buttons: { "Steer again": "enabled" },
    name: "a native steer the Node took as new",
    omits: ["<textarea"],
    shows: ["<dt>Delivery</dt><dd>New</dd>", `<dd>${SENT.turn.id}</dd>`],
    state: { receipt: STEERED, status: "done" },
    words: "Delivered into the running turn.",
  },
  {
    name: "an interrupted turn's steer the Node had already taken",
    shows: ["<dd>Duplicate: the Node had already taken this steer</dd>"],
    state: {
      receipt: { ...STEERED, delivery: "duplicate", path: "interrupt-restart" },
      status: "done",
    },
    words: "in-flight work discarded",
  },
  {
    buttons: FORM,
    name: "a preview refused as a conflict",
    shows: ["Use the other API.</textarea>"],
    state: { reason: "conflict", stage: "preview", status: "failed" },
    words: "no longer running, or the Session changed",
  },
  {
    buttons: FORM,
    name: "a confirmation refused as a conflict",
    shows: ["Use the other API.</textarea>"],
    state: { reason: "conflict", stage: "confirm", status: "failed" },
    words: "The steer was not sent: the preview expired",
  },
  {
    buttons: { "Confirm steer": "missing", "Try again": "enabled" },
    name: "a confirmation the Node did not answer, with its preview kept",
    shows: ['aria-label="Steer preview"'],
    state: {
      preview: RESTART,
      reason: "offline",
      stage: "confirm",
      status: "failed",
    },
    words: "the steer may already have been sent",
  },
];

describe("the steer view", () => {
  it.each(VIEWS)(
    "shows $name",
    ({ buttons = {}, omits = [], shows = [], state, words }) => {
      const html = view({ initial: "Use the other API.", state });
      expect(status(html)).toContain(words);
      shows.forEach((text) => {
        expect(html).toContain(text);
      });
      omits.forEach((text) => {
        expect(html).not.toContain(text);
      });
      Object.entries(buttons).forEach(([name, expected]) => {
        expect(buttonState(html, name)).toBe(expected);
      });
    },
  );
});

describe("every steer refusal", () => {
  it("shows words at both stages and never the Node's code", () => {
    const failures = REASONS.flatMap((reason) =>
      STAGES.map((stage) =>
        view({
          state:
            reason === "invalid" || reason === "unknown"
              ? { code: "path_invalid", reason, stage, status: "failed" }
              : { reason, stage, status: "failed" },
        }),
      ),
    );
    expect(failures).toHaveLength(REASONS.length * STAGES.length);
    failures.forEach((html) => {
      expect(status(html).length).toBeGreaterThan(20);
      expect(html).not.toContain("path_invalid");
    });
  });
});

describe("the turn a steer is for", () => {
  const idle: State = { status: "idle" };
  const done: State = { receipt: STEERED, status: "done" };
  const previewed: State = { preview: PREVIEW, status: "previewed" };

  it("is the running turn while idle, and shows nothing when none runs", () => {
    expect(steerTurn(idle, "turn_02", "turn_01")).toBe("turn_02");
    expect(steerTurn(idle, undefined, "turn_01")).toBeUndefined();
  });

  it("stays the turn the steer began on after that turn ends or another starts", () => {
    expect(steerTurn(done, undefined, "turn_01")).toBe("turn_01");
    expect(steerTurn(previewed, "turn_02", "turn_01")).toBe("turn_01");
  });
});

describe("the steer input", () => {
  const render = (turnId?: string) => {
    const { host, requests } = scriptedReads(answerWith({}));
    const html = renderToStaticMarkup(
      <HostProvider value={host}>
        <SteerInput
          onDone={vi.fn()}
          sessionId="session_01"
          sessionRevision="4"
          {...(turnId === undefined ? {} : { turnId })}
        />
      </HostProvider>,
    );
    return { html, requests };
  };

  it("renders the idle form for the running turn and asks nothing until a person previews", () => {
    const { html, requests } = render("turn_01");
    expect(html).toContain(">Steer the running turn</label>");
    expect(buttonState(html, "Preview steer")).toBe("enabled");
    expect(requests).toEqual([]);
  });

  it("renders nothing while no turn runs and no steer is open", () => {
    expect(render().html).toBe("");
  });
});
