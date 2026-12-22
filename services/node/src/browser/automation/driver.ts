import type { BrowserAction, BrowserDriver } from "@maiaos/protocol";
import { Effect } from "effect";
import type { Page } from "playwright-core";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

export type BrowserActionInput = {
  readonly action: BrowserAction;
  readonly key?: string;
  readonly ref: string;
  readonly submit?: boolean;
  readonly text?: string;
  readonly values?: readonly string[];
};

/**
 * What reads and acts on one Session's page: the external automation CLI,
 * or the Node's built-in Playwright path when that CLI is absent. Either one
 * reaches the network through the Node's gate and nothing else.
 */
export type PageDriver = {
  readonly act: (
    input: BrowserActionInput,
    page: Page,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly kind: BrowserDriver;
  readonly screenshot: (
    fullPage: boolean,
    page: Page,
  ) => Effect.Effect<Uint8Array, NodeRuntimeError>;
  /** The page as an accessibility tree with refs, before any cut. */
  readonly snapshot: (page: Page) => Effect.Effect<string, NodeRuntimeError>;
};

export const actionFailed = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("browser_action_failed", message);

export const refNotFound = (ref: string): NodeRuntimeError =>
  makeNodeRuntimeError(
    "browser_ref_not_found",
    `The page holds no element ${ref} now: take a new snapshot.`,
  );

export const errorMessage = (error: unknown): string =>
  error instanceof Error
    ? (error.message.split("\n")[0] ?? "").slice(0, 160)
    : "";

/** Runs one Playwright step as a typed failure. */
export const step = <TValue>(
  label: string,
  run: () => Promise<TValue>,
): Effect.Effect<TValue, NodeRuntimeError> =>
  Effect.tryPromise({
    catch: (error) => actionFailed(`${label} failed: ${errorMessage(error)}`),
    try: run,
  });

type Target = ReturnType<Page["locator"]>;

/** The action itself on its one element. */
const actOn = (
  target: Target,
  input: BrowserActionInput,
  timeout: number,
): Effect.Effect<void, NodeRuntimeError> => {
  const label = `The ${input.action}`;
  switch (input.action) {
    case "type":
      return step(label, () => target.fill(input.text ?? "", { timeout })).pipe(
        Effect.andThen(
          input.submit === true
            ? step(label, () => target.press("Enter", { timeout }))
            : Effect.void,
        ),
      );
    case "press":
      return step(label, () => target.press(input.key ?? "", { timeout }));
    case "select":
      return Effect.asVoid(
        step(label, () =>
          target.selectOption([...(input.values ?? [])], { timeout }),
        ),
      );
    case "click":
      return step(label, () => target.click({ timeout }));
  }
};

const performAction = (
  page: Page,
  input: BrowserActionInput,
  timeout: number,
): Effect.Effect<void, NodeRuntimeError> => {
  const target = page.locator(`aria-ref=${input.ref}`);
  const present = Effect.tryPromise({
    catch: () => refNotFound(input.ref),
    try: () => target.count(),
  }).pipe(
    Effect.flatMap((count) =>
      count === 1 ? Effect.void : Effect.fail(refNotFound(input.ref)),
    ),
  );
  return Effect.andThen(present, actOn(target, input, timeout));
};

/** The built-in driver: Playwright's own tree, actions and screenshots. */
export const builtInDriver = (
  actionTimeoutMilliseconds: number,
): PageDriver => ({
  act: (input, page) => performAction(page, input, actionTimeoutMilliseconds),
  kind: "built_in",
  screenshot: (fullPage, page) =>
    Effect.map(
      step("The screenshot", () => page.screenshot({ fullPage, type: "png" })),
      (png) => new Uint8Array(png),
    ),
  snapshot: (page) =>
    step("The snapshot", () => page.ariaSnapshot({ mode: "ai" })),
});
