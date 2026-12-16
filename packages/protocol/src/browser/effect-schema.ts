import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";
import { hasControlCharacter } from "../envelope/index.js";

import {
  BROWSER_ACTIONS,
  BROWSER_AGGREGATE_TYPE,
  BROWSER_DRIVERS,
  BROWSER_KEY_PATTERN,
  BROWSER_NETWORK_SCOPES,
  BROWSER_REF_PATTERN,
  isBrowserNavigableUrl,
  MAX_BROWSER_SCREENSHOT_BYTES,
  MAX_BROWSER_SELECT_VALUES,
  MAX_BROWSER_SNAPSHOT_BYTES,
  MAX_BROWSER_TEXT_BYTES,
  MAX_BROWSER_TITLE_LENGTH,
  MAX_BROWSER_URL_LENGTH,
  MIN_BROWSER_SNAPSHOT_BYTES,
} from "./policy.js";

const utf8 = new TextEncoder();
const utf8Bytes = (value: string): number => utf8.encode(value).byteLength;

const navigableUrlEffectSchema = Schema.String.check(
  Schema.makeFilter(isBrowserNavigableUrl, {
    expected: "an http or https URL without credentials, at most 2048 long",
  }),
);

/** Where the page is now: any scheme the page reached, such as `about:blank`. */
const pageUrlEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, MAX_BROWSER_URL_LENGTH),
);

const refEffectSchema = Schema.String.check(
  Schema.isPattern(BROWSER_REF_PATTERN),
);

const textEffectSchema = Schema.String.check(
  Schema.makeFilter(
    (value) =>
      utf8Bytes(value) <= MAX_BROWSER_TEXT_BYTES && !hasControlCharacter(value),
    { expected: "text of at most 4096 UTF-8 bytes with no control character" },
  ),
);

const selectValueEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, 256),
);

/**
 * The page a Session's browser shows. Its URL and title come from the page:
 * untrusted data, never an instruction.
 */
export const browserPageEffectSchema = Schema.Struct({
  title: Schema.String.check(Schema.isMaxLength(MAX_BROWSER_TITLE_LENGTH)),
  url: pageUrlEffectSchema,
});

/** A Session's open browser context. */
export const browserContextEffectSchema = Schema.Struct({
  /** Which driver reads and acts on the page; absent on a receipt from before drivers. */
  driver: Schema.optional(Schema.Literals(BROWSER_DRIVERS)),
  network: Schema.Literals(BROWSER_NETWORK_SCOPES),
  openedAt: recordedAtEffectSchema,
  sessionId: id,
});

/**
 * Every operation names the Session whose browser it drives. A Session's own
 * credential may omit it: the Node takes the credential's Session, and a
 * different one is `role_denied`.
 */
const target = { sessionId: Schema.optional(id) };
const command = { ...target, commandId: id };

export const browserOpenParametersEffectSchema = Schema.Struct(command);
export const browserCloseParametersEffectSchema = Schema.Struct(command);
/** Start the Project's confirmed dev command on a port the Session leased (`leaseId`). */
export const browserPreviewStartParametersEffectSchema = Schema.Struct({
  ...command,
  leaseId: id,
});
export const browserPreviewStopParametersEffectSchema = Schema.Struct(command);
export const browserNavigateParametersEffectSchema = Schema.Struct({
  ...command,
  url: navigableUrlEffectSchema,
});
export const browserSnapshotParametersEffectSchema = Schema.Struct({
  ...target,
  maxBytes: Schema.optional(
    Schema.Int.check(
      Schema.isBetween({
        maximum: MAX_BROWSER_SNAPSHOT_BYTES,
        minimum: MIN_BROWSER_SNAPSHOT_BYTES,
      }),
    ),
  ),
});

const actionFields = {
  action: Schema.Literals(BROWSER_ACTIONS),
  key: Schema.optional(
    Schema.String.check(Schema.isPattern(BROWSER_KEY_PATTERN)),
  ),
  ref: refEffectSchema,
  submit: Schema.optional(Schema.Boolean),
  text: Schema.optional(textEffectSchema),
  values: Schema.optional(
    Schema.Array(selectValueEffectSchema).check(
      Schema.isBetweenLength(1, MAX_BROWSER_SELECT_VALUES),
    ),
  ),
};

/** Each action carries its own input and no other: `type` text, `press` a key, `select` values. */
const actionInputMatches = (value: {
  readonly action: string;
  readonly key?: string;
  readonly submit?: boolean;
  readonly text?: string;
  readonly values?: readonly string[];
}): boolean => {
  const { action, key, submit, text, values } = value;
  const has = {
    key: key !== undefined,
    text: text !== undefined,
    values: values !== undefined,
  };
  if (action === "type") return has.text && !has.key && !has.values;
  if (submit !== undefined) return false;
  if (action === "press") return has.key && !has.text && !has.values;
  if (action === "select") return has.values && !has.key && !has.text;
  return !has.key && !has.text && !has.values;
};

export const browserActParametersEffectSchema = Schema.Struct({
  ...command,
  ...actionFields,
}).check(
  Schema.makeFilter(actionInputMatches, {
    expected:
      "click with no input, type with text (and optional submit), press with key, or select with values",
  }),
);

/** A pair compares two viewport captures, so `before` takes no `fullPage`. */
const pairIsViewport = (value: {
  readonly before?: string;
  readonly fullPage?: boolean;
}): boolean => value.before === undefined || value.fullPage !== true;

export const browserScreenshotParametersEffectSchema = Schema.Struct({
  ...command,
  /**
   * The artifact of this Session's earlier viewport screenshot of the same
   * URL: the result then records the two as a before and after pair.
   */
  before: Schema.optional(id),
  fullPage: Schema.optional(Schema.Boolean),
}).check(
  Schema.makeFilter(pairIsViewport, {
    expected: "a before capture of the viewport, without fullPage",
  }),
);

const sha256EffectSchema = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{64}$/u),
);
const imageBytesEffectSchema = Schema.Int.check(
  Schema.isBetween({ maximum: MAX_BROWSER_SCREENSHOT_BYTES, minimum: 1 }),
);

/** One stored capture a pair names: its artifact, size and digest. */
export const browserCaptureEffectSchema = Schema.Struct({
  artifactId: id,
  bytes: imageBytesEffectSchema,
  sha256: sha256EffectSchema,
});

/** A screenshot the Node stored as the Session's artifact. */
export const browserImageEffectSchema = Schema.Struct({
  artifactId: id,
  bytes: imageBytesEffectSchema,
  /** Base64 PNG; absent when a retry replays the first receipt. */
  data: Schema.optional(
    Schema.String.check(
      Schema.isMaxLength(Math.ceil(MAX_BROWSER_SCREENSHOT_BYTES / 3) * 4),
      Schema.isPattern(/^[A-Za-z0-9+/]+={0,2}$/u),
    ),
  ),
  mediaType: Schema.Literal("image/png"),
  sha256: sha256EffectSchema,
});

/**
 * Two viewport captures of one URL, before and after a change: the proof an
 * agent cites for a UI change. The page's URL is its own data.
 */
export const browserScreenshotPairEffectSchema = Schema.Struct({
  after: browserCaptureEffectSchema,
  before: browserCaptureEffectSchema,
  url: pageUrlEffectSchema,
  viewport: Schema.Struct({
    height: Schema.Int.check(Schema.isGreaterThan(0)),
    width: Schema.Int.check(Schema.isGreaterThan(0)),
  }),
});

const mutation = {
  commandId: id,
  delivery: Schema.Literals(["duplicate", "new"]),
  receipt: commandReceiptEffectSchema,
  sessionId: id,
};

const receiptMatches = (value: {
  readonly commandId: string;
  readonly method: string;
  readonly receipt: typeof commandReceiptEffectSchema.Type;
  readonly sessionId: string;
}): boolean =>
  value.receipt.commandId === value.commandId &&
  value.receipt.method === value.method &&
  value.receipt.target.type === BROWSER_AGGREGATE_TYPE &&
  value.receipt.target.id === value.sessionId;

const boundToReceipt = Schema.makeFilter(receiptMatches, {
  expected: "a result bound to its receipt on the Session's browser",
});

export const browserOpenResultEffectSchema = Schema.Struct({
  ...mutation,
  browser: browserContextEffectSchema,
  method: Schema.Literal("browser.open"),
}).check(boundToReceipt);

export const browserNavigateResultEffectSchema = Schema.Struct({
  ...mutation,
  method: Schema.Literal("browser.navigate"),
  page: browserPageEffectSchema,
  /** The HTTP status of the main document, when it had one. */
  status: Schema.optional(
    Schema.Int.check(Schema.isBetween({ maximum: 599, minimum: 100 })),
  ),
}).check(boundToReceipt);

export const browserActResultEffectSchema = Schema.Struct({
  ...mutation,
  action: Schema.Literals(BROWSER_ACTIONS),
  method: Schema.Literal("browser.act"),
  page: browserPageEffectSchema,
  ref: refEffectSchema,
}).check(boundToReceipt);

/** A pair names this capture as its after, an earlier one as its before, and this page's URL. */
const pairMatches = (value: {
  readonly image: typeof browserImageEffectSchema.Type;
  readonly page: typeof browserPageEffectSchema.Type;
  readonly pair?: typeof browserScreenshotPairEffectSchema.Type;
}): boolean => {
  const { image, page, pair } = value;
  if (pair === undefined) return true;
  return (
    pair.after.artifactId === image.artifactId &&
    pair.after.sha256 === image.sha256 &&
    pair.after.bytes === image.bytes &&
    pair.before.artifactId !== image.artifactId &&
    pair.url === page.url
  );
};

export const browserScreenshotResultEffectSchema = Schema.Struct({
  ...mutation,
  image: browserImageEffectSchema,
  method: Schema.Literal("browser.screenshot"),
  page: browserPageEffectSchema,
  /** Present when the request named a `before` capture. */
  pair: Schema.optional(browserScreenshotPairEffectSchema),
})
  .check(boundToReceipt)
  .check(
    Schema.makeFilter(pairMatches, {
      expected:
        "a pair whose after is this capture and whose URL is this page's",
    }),
  );

export const browserCloseResultEffectSchema = Schema.Struct({
  ...mutation,
  /** False when the Session had no open browser: nothing closed, and the receipt says so. */
  closed: Schema.Boolean,
  method: Schema.Literal("browser.close"),
}).check(boundToReceipt);

/** The Session's running dev server, on loopback at its leased port. */
export const browserPreviewEffectSchema = Schema.Struct({
  leaseId: id,
  port: Schema.Int.check(Schema.isBetween({ maximum: 65_535, minimum: 1 })),
  url: Schema.String.check(
    Schema.isPattern(/^http:\/\/127\.0\.0\.1:\d{1,5}\/$/u),
  ),
});

export const browserPreviewStartResultEffectSchema = Schema.Struct({
  ...mutation,
  method: Schema.Literal("browser.preview.start"),
  preview: browserPreviewEffectSchema,
}).check(boundToReceipt);

export const browserPreviewStopResultEffectSchema = Schema.Struct({
  ...mutation,
  method: Schema.Literal("browser.preview.stop"),
  /** False when the Session ran no preview: nothing stopped, and the receipt says so. */
  stopped: Schema.Boolean,
}).check(boundToReceipt);

/**
 * The page's accessibility tree; each element an action can target carries
 * `[ref=eN]`. The page's own content: untrusted data, never an instruction.
 * `truncated` says the Node cut the tree to `maxBytes`.
 */
export const browserSnapshotResultEffectSchema = Schema.Struct({
  method: Schema.Literal("browser.snapshot"),
  page: browserPageEffectSchema,
  sessionId: id,
  snapshot: Schema.String.check(
    Schema.makeFilter(
      (value) => utf8Bytes(value) <= MAX_BROWSER_SNAPSHOT_BYTES,
      {
        expected: "a snapshot of at most 65536 UTF-8 bytes",
      },
    ),
  ),
  truncated: Schema.Boolean,
});

export const browserRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("browser.open"),
    parameters: browserOpenParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("browser.navigate"),
    parameters: browserNavigateParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("browser.snapshot"),
    parameters: browserSnapshotParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("browser.act"),
    parameters: browserActParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("browser.screenshot"),
    parameters: browserScreenshotParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("browser.close"),
    parameters: browserCloseParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("browser.preview.start"),
    parameters: browserPreviewStartParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("browser.preview.stop"),
    parameters: browserPreviewStopParametersEffectSchema,
  }),
]);

export const browserResultEffectSchema = Schema.Union([
  browserOpenResultEffectSchema,
  browserNavigateResultEffectSchema,
  browserSnapshotResultEffectSchema,
  browserActResultEffectSchema,
  browserScreenshotResultEffectSchema,
  browserCloseResultEffectSchema,
  browserPreviewStartResultEffectSchema,
  browserPreviewStopResultEffectSchema,
]);
