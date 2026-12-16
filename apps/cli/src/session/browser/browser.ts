import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  BROWSER_ACTIONS,
  type BrowserAction,
  type LocalNodeCallMethod,
  type LocalNodeCallParameters,
  type LocalNodeCallResult,
  MAX_BROWSER_SNAPSHOT_BYTES,
  MIN_BROWSER_SNAPSHOT_BYTES,
} from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import {
  fields,
  type OutputContext,
  writeNodeResult,
} from "../../command-line/emit/index.js";
import {
  CliArgumentError,
  type OptionSpec,
  type ParsedOptions,
  parseOptionsWith,
  requirePositionals,
} from "../../command-line/input/index.js";
import { type CliNodeCall, commandIdentifier } from "../../local-node/index.js";

/** The part of the CLI's context the browser leaves read: where they write and the Node they address. */
export type BrowserContext = OutputContext & {
  readonly dependencies: { readonly call?: CliNodeCall };
};

type BrowserMethod = Extract<LocalNodeCallMethod, `browser.${string}`>;

const spec = (
  allowed: readonly string[],
  flags: readonly string[] = [],
  repeatable: readonly string[] = [],
): OptionSpec => ({
  allowed: new Set(allowed),
  allowedFlags: new Set(flags),
  repeatable: new Set(repeatable),
});

const callOf = (context: BrowserContext): CliNodeCall => {
  const { call } = context.dependencies;
  if (call === undefined)
    throw new CliArgumentError("The Session browser is unavailable.");
  return call;
};

const pageEntries = (page: { readonly title: string; readonly url: string }) =>
  [
    ["URL", page.url],
    ["Title", page.title],
  ] as const;

type Entries = readonly (readonly [string, string | undefined])[];
type BrowserResult = LocalNodeCallResult<BrowserMethod>;

const imageEntries = (image: {
  readonly artifactId: string;
  readonly bytes: number;
  readonly sha256: string;
}): Entries => [
  ["Artifact", image.artifactId],
  ["Bytes", String(image.bytes)],
  ["SHA-256", image.sha256],
];

type ScreenshotPair = Extract<
  BrowserResult,
  { readonly method: "browser.screenshot" }
>["pair"];

/** A before and after pair: each capture's artifact and digest, the URL and the viewport. */
const pairEntries = (pair: ScreenshotPair): Entries => {
  if (pair === undefined) return [];
  const { after, before, url, viewport } = pair;
  return [
    ["Before", `${before.artifactId} ${before.sha256}`],
    ["After", `${after.artifactId} ${after.sha256}`],
    ["URL", url],
    ["Viewport", `${String(viewport.width)}x${String(viewport.height)}`],
  ];
};

type BrowserDriver = Extract<
  BrowserResult,
  { readonly method: "browser.open" }
>["browser"]["driver"];

/** Which driver reads and acts on the page; the built-in one says how to get the external one. */
const DRIVER_TEXT: Readonly<Record<NonNullable<BrowserDriver>, string>> = {
  ["built_in"]:
    "built-in (fallback: the Node found no agent-browser 0.45.0 on its PATH)",
  external: "external automation CLI",
};

const driverText = (driver: BrowserDriver): string | undefined =>
  driver === undefined ? undefined : DRIVER_TEXT[driver];

/** The opened browser's Session, network scope, driver and opening time. */
const openEntries = ({
  browser,
  sessionId,
}: Extract<BrowserResult, { readonly method: "browser.open" }>): Entries => [
  ["Session", sessionId],
  ["Network", browser.network],
  ["Driver", driverText(browser.driver)],
  ["Opened", browser.openedAt],
];

/** The dev server preview's URL, its leased port and the lease. */
const previewEntries = ({
  leaseId,
  port,
  url,
}: Extract<
  BrowserResult,
  { readonly method: "browser.preview.start" }
>["preview"]): Entries => [
  ["URL", url],
  ["Port", String(port)],
  ["Lease", leaseId],
];

const detailEntries = (
  result: Exclude<BrowserResult, { readonly method: "browser.snapshot" }>,
): Entries => {
  switch (result.method) {
    case "browser.open":
      return openEntries(result);
    case "browser.navigate":
      return [
        ...pageEntries(result.page),
        [
          "Status",
          result.status === undefined ? undefined : String(result.status),
        ],
      ];
    case "browser.act":
      return [
        ["Action", `${result.action} ${result.ref}`],
        ...pageEntries(result.page),
      ];
    case "browser.screenshot":
      return [...imageEntries(result.image), ...pairEntries(result.pair)];
    case "browser.close":
      return [["Closed", result.closed ? "yes" : "no browser was open"]];
    case "browser.preview.start":
      return previewEntries(result.preview);
    case "browser.preview.stop":
      return [["Stopped", result.stopped ? "yes" : "no preview was running"]];
  }
};

/** Prints what a browser operation answered; page text stays the page's, never an instruction. */
const textOf = (result: BrowserResult): string =>
  result.method === "browser.snapshot"
    ? `${result.snapshot}${result.truncated ? "\n[truncated]" : ""}`
    : fields([...detailEntries(result), ["Receipt", result.receipt.receiptId]]);

const send = <TMethod extends BrowserMethod>(
  context: BrowserContext,
  method: TMethod,
  parameters: LocalNodeCallParameters<TMethod>,
) =>
  Effect.map(callOf(context)(method, parameters), (result) =>
    writeNodeResult(result, context, {
      toResult: (value) => ({ command: method, result: value }),
      toText: ({ result: value }) => textOf(value),
    }),
  );

const sessionOf = (parsed: ParsedOptions, count: number): string => {
  requirePositionals(parsed.positionals, count);
  return parsed.positionals[0] ?? "";
};

const withCommandId = <TInput extends object>(
  parsed: ParsedOptions,
  input: TInput,
) =>
  Effect.map(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) => ({
      commandId,
      ...input,
    }),
  );

/** `maia session browser open <session-id>`. */
export const runSessionBrowserOpen = (
  tokens: readonly string[],
  context: BrowserContext,
): Effect.Effect<number, CliArgumentError, SecureRandom.SecureRandom> =>
  Effect.gen(function* () {
    const parsed = parseOptionsWith(tokens, spec(["--command-id"]));
    const parameters = yield* withCommandId(parsed, {
      sessionId: sessionOf(parsed, 1),
    });
    return yield* send(context, "browser.open", parameters);
  });

/** `maia session browser navigate <session-id> <url>`. */
export const runSessionBrowserNavigate = (
  tokens: readonly string[],
  context: BrowserContext,
): Effect.Effect<number, CliArgumentError, SecureRandom.SecureRandom> =>
  Effect.gen(function* () {
    const parsed = parseOptionsWith(tokens, spec(["--command-id"]));
    const sessionId = sessionOf(parsed, 2);
    const parameters = yield* withCommandId(parsed, {
      sessionId,
      url: parsed.positionals[1] ?? "",
    });
    return yield* send(context, "browser.navigate", parameters);
  });

const readMaxBytes = (value: string | undefined) => {
  if (value === undefined) return {};
  const parsed = /^\d{4,5}$/u.test(value) ? Number(value) : 0;
  if (
    parsed < MIN_BROWSER_SNAPSHOT_BYTES ||
    parsed > MAX_BROWSER_SNAPSHOT_BYTES
  )
    throw new CliArgumentError(
      `Option '--max-bytes' must be an integer from ${String(MIN_BROWSER_SNAPSHOT_BYTES)} to ${String(MAX_BROWSER_SNAPSHOT_BYTES)}.`,
    );
  return { maxBytes: parsed };
};

/** `maia session browser snapshot <session-id>`: the page's accessibility tree with refs. */
export const runSessionBrowserSnapshot = (
  tokens: readonly string[],
  context: BrowserContext,
): Effect.Effect<number, CliArgumentError, SecureRandom.SecureRandom> =>
  Effect.suspend(() => {
    const parsed = parseOptionsWith(tokens, spec(["--max-bytes"]));
    return send(context, "browser.snapshot", {
      sessionId: sessionOf(parsed, 1),
      ...readMaxBytes(parsed.options.get("--max-bytes")),
    });
  });

const ACTION_NAMES: readonly string[] = BROWSER_ACTIONS;
const isAction = (value: string): value is BrowserAction =>
  ACTION_NAMES.includes(value);

/** Each action's own input; the protocol schema refuses any other mix. */
const actionInput = (parsed: ParsedOptions, action: BrowserAction) => {
  const text = parsed.options.get("--text");
  const key = parsed.options.get("--key");
  const values = parsed.options.get("--value")?.split(",") ?? [];
  return {
    ...(text === undefined ? {} : { text }),
    ...(parsed.flags.has("--submit") ? { submit: true } : {}),
    ...(key === undefined ? {} : { key }),
    ...(action === "select" ? { values } : {}),
  };
};

/** `maia session browser act <session-id> <action> <ref>`. */
export const runSessionBrowserAct = (
  tokens: readonly string[],
  context: BrowserContext,
): Effect.Effect<number, CliArgumentError, SecureRandom.SecureRandom> =>
  Effect.gen(function* () {
    const parsed = parseOptionsWith(
      tokens,
      spec(
        ["--command-id", "--key", "--text", "--value"],
        ["--submit"],
        ["--value"],
      ),
    );
    const sessionId = sessionOf(parsed, 3);
    const action = parsed.positionals[1] ?? "";
    if (!isAction(action))
      return yield* new CliArgumentError(
        `The action must be one of ${BROWSER_ACTIONS.join(", ")}.`,
      );
    const parameters = yield* withCommandId(parsed, {
      action,
      ref: parsed.positionals[2] ?? "",
      sessionId,
      ...actionInput(parsed, action),
    });
    return yield* send(context, "browser.act", parameters);
  });

/** Writes the PNG readable by its owner alone; a replayed answer carries no image to write. */
const writePng = (path: string, base64: string | undefined) =>
  Effect.gen(function* () {
    if (base64 === undefined)
      return yield* new CliArgumentError(
        "A retry of this command ID carries no image: take a new screenshot to write '--out'.",
      );
    const fs = yield* FileSystem.FileSystem;
    yield* fs.writeFile(path, Buffer.from(base64, "base64"), { mode: 0o600 });
  }).pipe(
    Effect.catchTag("PlatformError", () =>
      Effect.fail(
        new CliArgumentError("Option '--out' must name a writable file."),
      ),
    ),
    Effect.provide(NodeFileSystem.layer),
  );

/**
 * `maia session browser screenshot <session-id>`: a PNG the Node keeps as
 * the Session's artifact, also written to `--out`. `--before` names an
 * earlier capture of the same URL, recorded with this one as a pair.
 */
export const runSessionBrowserScreenshot = (
  tokens: readonly string[],
  context: BrowserContext,
): Effect.Effect<number, CliArgumentError, SecureRandom.SecureRandom> =>
  Effect.gen(function* () {
    const parsed = parseOptionsWith(
      tokens,
      spec(["--before", "--command-id", "--out"], ["--full-page"]),
    );
    const before = parsed.options.get("--before");
    const parameters = yield* withCommandId(parsed, {
      sessionId: sessionOf(parsed, 1),
      ...(before === undefined ? {} : { before }),
      ...(parsed.flags.has("--full-page") ? { fullPage: true } : {}),
    });
    const out = parsed.options.get("--out");
    const result = yield* callOf(context)("browser.screenshot", parameters);
    if (out !== undefined && result.ok)
      yield* writePng(out, result.value.image.data);
    return writeNodeResult(result, context, {
      toResult: (value) => ({
        command: "browser.screenshot",
        result: value,
      }),
      toText: ({ result: value }) => textOf(value),
    });
  });

/** `maia session browser close <session-id>`. */
export const runSessionBrowserClose = (
  tokens: readonly string[],
  context: BrowserContext,
): Effect.Effect<number, CliArgumentError, SecureRandom.SecureRandom> =>
  Effect.gen(function* () {
    const parsed = parseOptionsWith(tokens, spec(["--command-id"]));
    const parameters = yield* withCommandId(parsed, {
      sessionId: sessionOf(parsed, 1),
    });
    return yield* send(context, "browser.close", parameters);
  });

/** `maia session browser preview start <session-id> --lease-id <id>`: the Session's dev server on its leased port. */
export const runSessionBrowserPreviewStart = (
  tokens: readonly string[],
  context: BrowserContext,
): Effect.Effect<number, CliArgumentError, SecureRandom.SecureRandom> =>
  Effect.gen(function* () {
    const parsed = parseOptionsWith(
      tokens,
      spec(["--command-id", "--lease-id"]),
    );
    const leaseId = parsed.options.get("--lease-id");
    if (leaseId === undefined)
      return yield* Effect.fail(
        new CliArgumentError("Name the Session's port lease with --lease-id."),
      );
    const parameters = yield* withCommandId(parsed, {
      leaseId,
      sessionId: sessionOf(parsed, 1),
    });
    return yield* send(context, "browser.preview.start", parameters);
  });

/** `maia session browser preview stop <session-id>`. */
export const runSessionBrowserPreviewStop = (
  tokens: readonly string[],
  context: BrowserContext,
): Effect.Effect<number, CliArgumentError, SecureRandom.SecureRandom> =>
  Effect.gen(function* () {
    const parsed = parseOptionsWith(tokens, spec(["--command-id"]));
    const parameters = yield* withCommandId(parsed, {
      sessionId: sessionOf(parsed, 1),
    });
    return yield* send(context, "browser.preview.stop", parameters);
  });
