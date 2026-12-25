import { expect, type Page } from "@playwright/test";

import {
  fakeSessionCommands,
  type SessionCommandAnswer,
  type SessionCommandCall,
} from "../../../codex/faked/session-commands.ts";
import type { SessionKey } from "../../../flows/fixture.ts";
import { idOf } from "../../../seed/seed.ts";
import { openIn, projectUrl, seededOf } from "../../layout/shell.ts";

/**
 * A Session's executor commands in the chat's composer, over a faked Node:
 * the test Node's stand-in executor reports no harness version, so it
 * declares no command. Every seeded Session runs Codex, so the fake lays
 * the list Codex CLI declares (its `/compact` runs alone), with previews
 * and confirmations, over `session.command.*`; every other request reaches
 * the Node.
 */

const AT = "2026-12-05T08:00:00.000Z";

const LIST = {
  commands: [
    { class: "mutating", name: "compact", takesArguments: false },
    { class: "mutating", name: "goal" },
    { class: "read-only", name: "review" },
    { class: "refused", name: "cd", reason: "working-directory" },
    { class: "refused", name: "logout", reason: "login" },
    { class: "refused", name: "mcp", reason: "mcp-servers" },
    { class: "refused", name: "permissions", reason: "permissions" },
  ],
  executor: "codex-cli",
  harnessVersion: "0.153.0",
  transport: "app-server",
};

type Json = Record<string, unknown>;

/** How the fake answers, which a test changes before it acts. */
export type Node = {
  /** How long a preview's offer holds, in milliseconds. */
  offerFor: number;
  /** How long the Node takes to answer a preview, in milliseconds. */
  previewAfter?: number;
  /** The Node refuses the next preview with this code and message. */
  refusePreview?: { readonly code: string; readonly message: string };
};

const lineOf = (parameters: Json) =>
  parameters.arguments === undefined
    ? `/${String(parameters.command)}`
    : `/${String(parameters.command)} ${String(parameters.arguments)}`;

/** The commands that read: Codex's `/review`. */
const READS = new Set(["review"]);

const classOf = (parameters: Json) =>
  READS.has(String(parameters.command)) ? "read-only" : "mutating";

const confirmed = (parameters: Json): Json => ({
  class: classOf(parameters),
  delivery: "new",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: parameters.commandId,
    createdAt: AT,
    eventCursor: "9",
    method: "turn.send",
    receiptId: `receipt_${String(parameters.commandId)}`,
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "turn_command", type: "turn" },
    updatedAt: AT,
  },
  turn: {
    createdAt: AT,
    id: "turn_command",
    input: { text: lineOf(parameters), type: "text" },
    revision: "1",
    schemaVersion: 1,
    sessionId: parameters.sessionId,
    sessionRevision: parameters.expectedRevision,
    state: "queued",
    updatedAt: AT,
  },
});

const answerOf =
  (node: Node) =>
  async ({
    method,
    parameters,
  }: SessionCommandCall): Promise<SessionCommandAnswer> => {
    if (method === "session.command.list")
      return { result: { ...LIST, sessionId: parameters.sessionId } };
    if (method === "session.command.confirm")
      return { result: confirmed(parameters) };
    if (node.refusePreview !== undefined) return { error: node.refusePreview };
    await new Promise((resolve) => setTimeout(resolve, node.previewAfter ?? 0));
    return {
      result: {
        ...parameters,
        class: classOf(parameters),
        inputDigest: "a".repeat(64),
        proof: "b".repeat(43),
        validUntil: new Date(Date.now() + node.offerFor).toISOString(),
      },
    };
  };

/** Opens a seeded Session over the fake and waits for its list to reach the menu. */
export const openSession = async (page: Page, key: SessionKey, node: Node) => {
  const fake = await fakeSessionCommands(page, answerOf(node));
  await openIn(
    page,
    await projectUrl("web", `/s/${idOf(await seededOf(), key)}`),
  );
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Compact context" }),
  ).toBeVisible();
  return fake;
};

export const methodsOf = (calls: readonly SessionCommandCall[]) =>
  calls
    .map(({ method }) => method)
    .filter((method) => method !== "session.command.list");

export const commandBar = (page: Page, line: string) =>
  page.getByRole("group", { name: `Run ${line}` });

/** An operation ID, such as `connection.login.start`: never in the words a person reads. */
export const OPERATION_ID = /\b[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+\b/u;
