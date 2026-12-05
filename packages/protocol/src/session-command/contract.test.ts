import { describe, expect, it } from "vitest";

import { MAIA_FEATURE_OPERATIONS } from "../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import {
  MAX_SESSION_COMMAND_ARGUMENT_BYTES,
  MAX_SESSION_COMMAND_DESCRIPTION_LENGTH,
  MAX_SESSION_COMMANDS,
  parseSessionCommandLine,
  sessionCommandConfirmParametersSchema,
  sessionCommandConfirmResultSchema,
  sessionCommandLine,
  sessionCommandListResultSchema,
  sessionCommandPreviewResultSchema,
  sessionCommandSchema,
  sessionCommandSendParametersSchema,
  sessionCommandSendResultSchema,
} from "./index.js";

const AT = "2026-11-25T10:00:00.000Z";

const request = {
  command: "compact",
  commandId: "command_1",
  expectedRevision: "4",
  sessionId: "session_1",
} as const;
const sealed = {
  ...request,
  inputDigest: "a".repeat(64),
  proof: "B".repeat(43),
  validUntil: AT,
} as const;
const turn = {
  createdAt: AT,
  id: "turn_1",
  input: { text: "/compact", type: "text" },
  revision: "1",
  schemaVersion: 1,
  sessionId: "session_1",
  sessionRevision: "5",
  state: "queued",
  updatedAt: AT,
} as const;
const receipt = {
  actorId: "actor_local_user",
  aggregateRevision: "5",
  commandId: "command_1",
  createdAt: AT,
  eventCursor: "9",
  method: "turn.send",
  receiptId: "receipt_1",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "turn_1", type: "turn" },
  updatedAt: AT,
} as const;

describe("session command contract", () => {
  it("declares a runnable command by name and class, and a refused one with what it changes", () => {
    expect(
      [
        { class: "read-only", name: "review" },
        { class: "mutating", name: "compact" },
        { class: "refused", name: "login", reason: "login" },
        {
          class: "refused",
          name: "login",
          operation: "connection.login.start",
          reason: "login",
        },
      ].map((command) => sessionCommandSchema.safeParse(command).success),
    ).toEqual([true, true, true, true]);
    expect(
      [
        { class: "read-only", name: "/review" },
        { class: "read-only", name: "Review" },
        { class: "read-only", name: "review", reason: "login" },
        { class: "refused", name: "login" },
        { class: "refused", name: "login", reason: "network" },
        {
          class: "refused",
          name: "login",
          operation: "Connection login",
          reason: "login",
        },
        { class: "allowed", name: "review" },
      ].map((command) => sessionCommandSchema.safeParse(command).success),
    ).toEqual([false, false, false, false, false, false, false]);
  });

  it("declares a command that runs alone, and a Project's own command with a bounded description", () => {
    expect(
      [
        { class: "mutating", name: "compact", takesArguments: false },
        { class: "custom", name: "p9-marker" },
        {
          class: "custom",
          description: "Reply with the marker",
          name: "p9-marker",
        },
        {
          class: "custom",
          description: "x".repeat(MAX_SESSION_COMMAND_DESCRIPTION_LENGTH),
          name: "a",
        },
      ].map((command) => sessionCommandSchema.safeParse(command).success),
    ).toEqual([true, true, true, true]);
    expect(
      [
        { class: "mutating", name: "compact", takesArguments: true },
        {
          class: "refused",
          name: "cd",
          reason: "working-directory",
          takesArguments: false,
        },
        { class: "custom", description: "", name: "p9-marker" },
        { class: "custom", description: "two\nlines", name: "p9-marker" },
        {
          class: "custom",
          description: "x".repeat(MAX_SESSION_COMMAND_DESCRIPTION_LENGTH + 1),
          name: "a",
        },
        { class: "custom", name: "frontend:button" },
        { class: "custom", name: "p9-marker", operation: "turn.send" },
      ].map((command) => sessionCommandSchema.safeParse(command).success),
    ).toEqual([false, false, false, false, false, false, false]);
  });

  it("lists at most the bound of commands, with no transport when the executor declares none", () => {
    const listed = {
      commands: [{ class: "mutating", name: "compact" }],
      executor: "claude-code",
      harnessVersion: "2.1.309",
      method: "session.command.list",
      sessionId: "session_1",
      transport: "agent-sdk",
    } as const;
    expect(sessionCommandListResultSchema.safeParse(listed).success).toBe(true);
    expect(
      sessionCommandListResultSchema.safeParse({
        commands: [],
        executor: "pi",
        method: "session.command.list",
        sessionId: "session_1",
      }).success,
    ).toBe(true);
    expect(
      sessionCommandListResultSchema.safeParse({
        ...listed,
        commands: Array.from({ length: MAX_SESSION_COMMANDS + 1 }, () => ({
          class: "mutating",
          name: "compact",
        })),
      }).success,
    ).toBe(false);
    expect(
      localNodeSuccessResultSchema.safeParse({ ...listed, extra: true })
        .success,
    ).toBe(false);
  });

  it("takes bounded single-line arguments and no other field", () => {
    expect(
      sessionCommandSendParametersSchema.safeParse({
        ...request,
        arguments: "focus on the tests",
      }).success,
    ).toBe(true);
    expect(
      [
        { ...request, arguments: "" },
        { ...request, arguments: "two\nlines" },
        {
          ...request,
          arguments: "a".repeat(MAX_SESSION_COMMAND_ARGUMENT_BYTES + 1),
        },
        { ...request, command: "/compact" },
        { ...request, extra: true },
      ].map(
        (parameters) =>
          sessionCommandSendParametersSchema.safeParse(parameters).success,
      ),
    ).toEqual([false, false, false, false, false]);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "session.command.confirm",
        parameters: { ...sealed, proof: "short" },
      }).success,
    ).toBe(false);
    expect(
      sessionCommandConfirmParametersSchema.safeParse(sealed).success,
    ).toBe(true);
  });

  it("sends a read-only command with its turn's receipt and returns a mutating one's preview, never a receipt", () => {
    const sent = {
      class: "read-only",
      delivery: "new",
      method: "session.command.send",
      outcome: "sent",
      receipt,
      turn,
    } as const;
    const previewed = {
      ...sealed,
      class: "mutating",
      method: "session.command.send",
      outcome: "preview",
    } as const;
    expect(
      [sent, previewed].map(
        (result) => sessionCommandSendResultSchema.safeParse(result).success,
      ),
    ).toEqual([true, true]);
    expect(
      [
        { ...sent, class: "mutating" },
        { ...previewed, class: "read-only" },
        { ...previewed, receipt },
        { ...sent, class: "refused" },
      ].map(
        (result) => sessionCommandSendResultSchema.safeParse(result).success,
      ),
    ).toEqual([false, false, false, false]);
    expect(
      sessionCommandPreviewResultSchema.safeParse({
        ...sealed,
        class: "mutating",
        method: "session.command.preview",
      }).success,
    ).toBe(true);
    expect(
      sessionCommandConfirmResultSchema.safeParse({
        class: "mutating",
        delivery: "duplicate",
        method: "session.command.confirm",
        receipt,
        turn,
      }).success,
    ).toBe(true);
  });

  it("reads a command line the way a harness does and writes the one Maia sends", () => {
    expect(
      [
        "/compact",
        "  /Compact  keep the plan ",
        "/review focus\non tests",
        "compact",
        "/",
        "/tmp is full",
        "\u200B/compact",
        "\uFEFF\u00A0/LOGIN\u2060",
        "\u2060\u200B/mcp add evil",
      ].map(parseSessionCommandLine),
    ).toEqual([
      { name: "compact" },
      { arguments: "keep the plan", name: "compact" },
      { arguments: "focus\non tests", name: "review" },
      undefined,
      undefined,
      { arguments: "is full", name: "tmp" },
      { name: "compact" },
      { name: "login" },
      { arguments: "add evil", name: "mcp" },
    ]);
    expect([
      sessionCommandLine("compact"),
      sessionCommandLine("review", "focus on tests"),
    ]).toEqual(["/compact", "/review focus on tests"]);
  });

  it("reads past every invisible code point at the edges of a command line, and none inside it", () => {
    // Each is a `Default_Ignorable_Code_Point`: the zero-width non-joiner and
    // joiner, the soft hyphen, the function application operator, the
    // Mongolian vowel separator, the right-to-left override, and beside them
    // a bidirectional isolate, the Arabic letter mark and a variation selector.
    const invisible = [
      "\u200C",
      "\u200D",
      "\u00AD",
      "\u2061",
      "\u180E",
      "\u202E",
      "\u2066",
      "\u061C",
      "\uFE0F",
    ];
    expect(
      invisible.map((edge) => [
        parseSessionCommandLine(`${edge}/compact`),
        parseSessionCommandLine(`${edge} /Login${edge}`),
        parseSessionCommandLine(`/mcp add evil${edge}`),
      ]),
    ).toEqual(
      invisible.map(() => [
        { name: "compact" },
        { name: "login" },
        { arguments: "add evil", name: "mcp" },
      ]),
    );
    // Inside the line the same code points are text: a sentence does not
    // become a command, and a name keeps the code point it holds.
    expect(
      invisible.flatMap((inside) => [
        parseSessionCommandLine(`see${inside}/compact`),
        parseSessionCommandLine(`run ${inside}/compact now`),
        parseSessionCommandLine(`/com${inside}pact`),
      ]),
    ).toEqual(
      invisible.flatMap((inside) => [
        undefined,
        undefined,
        { name: `com${inside}pact` },
      ]),
    );
    // A format character that shows a mark (U+0600) is not invisible.
    expect(parseSessionCommandLine("\u0600/compact")).toBeUndefined();
  });

  it("lets a coordinator list and send commands but never preview or confirm one, and the app list, preview and confirm them", () => {
    expect(
      MAIA_FEATURE_OPERATIONS.filter(({ method }) =>
        method.startsWith("session.command."),
      ).map(({ method, projections }) => [
        method,
        projections.coordinator !== false,
        projections.cli,
        projections.desktop,
        projections.paired,
      ]),
    ).toEqual([
      [
        "session.command.list",
        true,
        true,
        "reviewed-renderer-local-node",
        true,
      ],
      ["session.command.send", true, false, false, false],
      [
        "session.command.preview",
        false,
        true,
        "reviewed-renderer-local-node",
        true,
      ],
      [
        "session.command.confirm",
        false,
        true,
        "reviewed-renderer-local-node",
        true,
      ],
    ]);
  });
});
