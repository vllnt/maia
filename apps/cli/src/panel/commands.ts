import { normalizePanelOrigin } from "@maiaos/agent/config";
import {
  NODE_API_PANEL_PATH,
  pairingConfirmParametersSchema,
  type PairingConfirmResult,
  type PairingPreviewResult,
} from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  fields,
  type OutputContext,
  writeNodeResult,
} from "../command-line/emit/index.js";
import {
  CliArgumentError,
  type OptionSpec,
  parseOptionsWith,
  requirePositionals,
} from "../command-line/input/index.js";
import {
  confirmParameters,
  readTwoPhaseMode,
  runTwoPhase,
  TWO_PHASE_FLAGS,
} from "../command-line/two-phase/index.js";
import type { CliNodeResult } from "../local-node/index.js";
import { commandIdentifier } from "../local-node/index.js";
import {
  formatPairingResult,
  type PairingCliDependencies,
} from "../pairing/index.js";

import type { PanelCliDependencies } from "./client.js";

type CommandContext = OutputContext & {
  readonly dependencies: Partial<PairingCliDependencies & PanelCliDependencies>;
};

type CommandEffect = Effect.Effect<
  number,
  CliArgumentError,
  SecureRandom.SecureRandom
>;

/** What `maia panel open` reports: the sign-in page it paired, and whether a local browser opened the panel. */
export type PanelOpened = {
  readonly expiresAt?: string;
  readonly opened: boolean;
  readonly pairingId: string;
  /** The page with its one-time code in the fragment, which no request carries. */
  readonly url: string;
};

const OPEN_OPTIONS: OptionSpec = {
  allowed: new Set(["--command-id", "--origin"]),
  allowedFlags: new Set(TWO_PHASE_FLAGS),
  repeatable: new Set(),
};

const NO_CODE =
  "This pairing's code was shown once already; run 'maia panel open' again for a new one.";

const BAD_ORIGIN = "--origin takes one https origin, as https://host:port.";

/** The origin `--origin` names in the form a browser sends, or `undefined` when the option is absent. */
const readOrigin = (value: string | undefined) => {
  const origin = value === undefined ? undefined : normalizePanelOrigin(value);
  return value !== undefined && origin === undefined
    ? Effect.fail(new CliArgumentError(BAD_ORIGIN))
    : Effect.succeed(origin);
};

type Needs = Pick<PairingCliDependencies, "confirmPairing" | "previewPairing"> &
  PanelCliDependencies;

/** A piped preview must mint an operator code: the panel signs in with nothing else. */
const operatorPairing = (preview: object) =>
  Effect.flatMap(
    confirmParameters(pairingConfirmParametersSchema, preview),
    (parameters) =>
      parameters.change.kind === "create" &&
      parameters.change.role === "operator"
        ? Effect.succeed(parameters)
        : Effect.fail(
            new CliArgumentError(
              "The piped preview does not pair an operator; confirm it with 'maia node pair --confirm-stdin'.",
            ),
          ),
  );

const pageOf = (
  confirmed: PairingConfirmResult,
  address: string,
): CliNodeResult<string> =>
  confirmed.code === undefined
    ? {
        error: { code: "conflict", message: NO_CODE, retryable: false },
        ok: false,
      }
    : { ok: true, value: `${address}#code=${confirmed.code}` };

/** The panel page of `origin` when `--origin` names one, else of this machine's own Node. */
const panelAddress = (
  needs: Needs,
  origin: string | undefined,
): ReturnType<Needs["panelAddress"]> =>
  origin === undefined
    ? needs.panelAddress()
    : Effect.succeed({ ok: true, value: `${origin}${NODE_API_PANEL_PATH}` });

/**
 * Confirms the operator pairing, then opens the panel's address in a browser.
 * The opener gets the address alone: a process argument is readable by every
 * local user (`/proc/<pid>/cmdline`), so the one-time code never goes there.
 * The sign-in page, with the code in its fragment, goes to this command's
 * own output and nowhere else. With `--json` no browser opens. With `origin`
 * the page is that origin's, for a browser on another machine, and no local
 * browser opens: the Node admits that sign-in from its own configured origin
 * alone.
 */
const confirmAndOpen =
  (needs: Needs, json: boolean, origin: string | undefined) =>
  (
    preview: object,
  ): Effect.Effect<
    CliNodeResult<PanelOpened>,
    CliArgumentError,
    SecureRandom.SecureRandom
  > =>
    Effect.gen(function* () {
      const parameters = yield* operatorPairing(preview);
      const address = yield* panelAddress(needs, origin);
      if (!address.ok) return address;
      const confirmed = yield* needs.confirmPairing(parameters);
      if (!confirmed.ok) return confirmed;
      const page = pageOf(confirmed.value, address.value);
      if (!page.ok) return page;
      const local = !json && origin === undefined;
      const opened = local && (yield* needs.openBrowser(address.value));
      const { expiresAt, pairingId } = confirmed.value;
      return {
        ok: true,
        value: {
          ...(expiresAt === undefined ? {} : { expiresAt }),
          opened,
          pairingId,
          url: page.value,
        },
      };
    });

/** Text always shows the sign-in page once; the code never appears on its own. */
const openedText = ({ expiresAt, opened, pairingId, url }: PanelOpened) =>
  fields([
    ["Panel", opened ? "opened in your browser" : "not opened"],
    ["Sign in", url],
    ["Pairing", pairingId],
    ["Expires", expiresAt],
  ]);

const requireNeeds = (
  dependencies: CommandContext["dependencies"],
): Effect.Effect<Needs, CliArgumentError> => {
  const { confirmPairing, openBrowser, panelAddress, previewPairing } =
    dependencies;
  return confirmPairing === undefined ||
    openBrowser === undefined ||
    panelAddress === undefined ||
    previewPairing === undefined
    ? Effect.fail(
        new CliArgumentError(
          "The panel is unavailable: the CLI has no Node client.",
        ),
      )
    : Effect.succeed({
        confirmPairing,
        openBrowser,
        panelAddress,
        previewPairing,
      });
};

const previewOperator = (needs: Needs, commandId: string | undefined) =>
  Effect.flatMap(commandIdentifier(commandId), (identifier) =>
    needs.previewPairing({
      change: { kind: "create", role: "operator" },
      commandId: identifier,
    }),
  );

const describePreview = (preview: PairingPreviewResult) =>
  formatPairingResult({ command: preview.method, result: preview });

const openPrompt = (origin: string | undefined) => ({
  describe: describePreview,
  question:
    origin === undefined
      ? "Pair the panel as an operator and open it in your browser?"
      : `Pair the panel as an operator for ${origin}?`,
});

/** `maia panel open`: pair the panel as an operator after a preview, then open it, or with `--origin` print its link. */
export const runPanelOpen = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptionsWith(tokens, OPEN_OPTIONS);
    requirePositionals(parsed.positionals, 0);
    const mode = readTwoPhaseMode(parsed.flags, context);
    const origin = yield* readOrigin(parsed.options.get("--origin"));
    const needs = yield* requireNeeds(context.dependencies);
    return yield* runTwoPhase({
      confirm: confirmAndOpen(needs, context.json, origin),
      context,
      mode,
      preview: () => previewOperator(needs, parsed.options.get("--command-id")),
      prompt: openPrompt(origin),
      writeConfirm: (result) =>
        writeNodeResult(result, context, {
          toResult: (value) => ({ command: "panel.open", result: value }),
          toText: ({ result: value }) => openedText(value),
        }),
      writePreview: (result) =>
        writeNodeResult(result, context, {
          toResult: (value) => ({ command: value.method, result: value }),
          toText: ({ result: value }) => describePreview(value),
        }),
    });
  });
