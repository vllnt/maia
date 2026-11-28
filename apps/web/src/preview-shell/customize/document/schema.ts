import { Result, Schema } from "effect";

/**
 * A person's own interface as one versioned document: theme tokens, layout
 * and widgets. It holds names from fixed lists and bounded numbers, never a
 * CSS property, a selector, a URL or code, so nothing a person or a model
 * writes into it can change more than the app's own table allows.
 */

/** The hue names a status colour may take; lightness and chroma stay the app's. */
export const HUES = [
  "grey",
  "red",
  "orange",
  "amber",
  "green",
  "teal",
  "blue",
  "violet",
  "pink",
] as const;
export type Hue = (typeof HUES)[number];
export const hueSchema = Schema.Literals(HUES);

/** The statuses whose colour a person may change. */
export const STATUS_KEYS = [
  "running",
  "needsYou",
  "unread",
  "failed",
  "done",
] as const;
export type StatusKey = (typeof STATUS_KEYS)[number];
export const statusKeySchema = Schema.Literals(STATUS_KEYS);

/** The hue each status has until a person picks another: grey while it runs, colour for the rest. */
export const DEFAULT_HUES: Readonly<Record<StatusKey, Hue>> = {
  done: "green",
  failed: "red",
  needsYou: "amber",
  running: "grey",
  unread: "blue",
};

/** The statuses a person acts on: no other status may look like one of them. */
const ATTENTION: readonly StatusKey[] = ["failed", "needsYou"];

export const DENSITIES = ["comfortable", "compact"] as const;
export const densitySchema = Schema.Literals(DENSITIES);
export const RADII = ["square", "soft", "round"] as const;
export const radiusSchema = Schema.Literals(RADII);
export const FONTS = ["mono", "sans"] as const;
export const fontSchema = Schema.Literals(FONTS);

const themeSchema = Schema.Struct({
  density: densitySchema,
  font: fontSchema,
  radius: radiusSchema,
  status: Schema.Struct({
    done: Schema.optionalKey(hueSchema),
    failed: Schema.optionalKey(hueSchema),
    needsYou: Schema.optionalKey(hueSchema),
    running: Schema.optionalKey(hueSchema),
    unread: Schema.optionalKey(hueSchema),
  }),
});

/**
 * The rail rows a person may reorder or hide. New Session and Settings are
 * not in the list, so no document can hide the way to start work or the way
 * back to this page.
 */
export const RAIL_SECTIONS = ["inbox", "goals", "agents", "routines"] as const;
export type RailSection = (typeof RAIL_SECTIONS)[number];
export const railSectionSchema = Schema.Literals(RAIL_SECTIONS);

/** The rail's own pane limits, in pixels. */
export const RAIL_WIDTH = { maximum: 400, minimum: 200 } as const;
export const railWidthSchema = Schema.Int.check(Schema.isBetween(RAIL_WIDTH));

const layoutSchema = Schema.Struct({
  rail: Schema.Struct({
    hidden: Schema.Array(railSectionSchema).check(Schema.isUnique()),
    /** Every section once, in the order shown. */
    sections: Schema.Array(railSectionSchema).check(
      Schema.isUnique(),
      Schema.isMinLength(RAIL_SECTIONS.length),
    ),
    width: Schema.optionalKey(railWidthSchema),
  }),
});

/** The named places a widget may sit. */
export const SLOTS = ["rail", "rail-foot"] as const;
export type Slot = (typeof SLOTS)[number];
export const slotSchema = Schema.Literals(SLOTS);

export const SESSION_STATUSES = [
  "running",
  "needs-you",
  "unread",
  "failed",
  "done",
  "idle",
] as const;
const sessionStatusSchema = Schema.Literals(SESSION_STATUSES);

/** A widget's name in the document: a short slug. */
export const widgetIdSchema = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]{0,31}$/u),
);

/** A title a person reads: letters, digits and plain punctuation, 1 to 40 characters, no markup. */
export const titleSchema = Schema.String.check(
  Schema.isPattern(/^[\p{L}\p{N}][\p{L}\p{N} .,:'()&/+-]{0,39}$/u),
);

/** What a widget reads: a source from the app's registry, filtered. It never names an operation. */
export const bindingSchema = Schema.Struct({
  source: Schema.Literal("sessions"),
  status: Schema.optionalKey(
    Schema.Array(sessionStatusSchema).check(
      Schema.isUnique(),
      Schema.isMinLength(1),
    ),
  ),
});

/** Which of the app's own components draw the widget. */
export const widgetViewSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("count") }),
  Schema.Struct({
    kind: Schema.Literal("list"),
    max: Schema.Int.check(Schema.isBetween({ maximum: 20, minimum: 1 })),
  }),
]);

export const SIZES = ["hidden", "line", "tile"] as const;
const sizeSchema = Schema.Literals(SIZES);

/** How large the widget is at each window width: gone, one row, or a tile with its rows. */
export const widgetSizeSchema = Schema.Struct({
  desktop: sizeSchema,
  phone: sizeSchema,
  tablet: sizeSchema,
});

export const widgetSchema = Schema.Struct({
  data: bindingSchema,
  id: widgetIdSchema,
  size: widgetSizeSchema,
  slot: slotSchema,
  title: titleSchema,
  view: widgetViewSchema,
});

/** The most widgets one document holds. */
export const MAX_WIDGETS = 12;

export const clientConfigSchema = Schema.Struct({
  layout: layoutSchema,
  theme: themeSchema,
  version: Schema.Literal(1),
  widgets: Schema.Array(widgetSchema).check(Schema.isMaxLength(MAX_WIDGETS)),
});

export type ClientConfig = typeof clientConfigSchema.Type;
export type Theme = ClientConfig["theme"];
export type Widget = typeof widgetSchema.Type;
export type WidgetView = typeof widgetViewSchema.Type;
export type WidgetSize = typeof widgetSizeSchema.Type;
export type Binding = typeof bindingSchema.Type;

/** The interface before anyone changed it: black and white, colour for status alone, no widget. */
export const DEFAULT_CONFIG: ClientConfig = {
  layout: { rail: { hidden: [], sections: RAIL_SECTIONS } },
  theme: { density: "comfortable", font: "mono", radius: "soft", status: {} },
  version: 1,
  widgets: [],
};

/**
 * The sources a widget may read: one row per read a signed-in browser may
 * already call. The registry names the operation, so a widget cannot.
 */
export const WIDGET_SOURCES = {
  sessions: {
    label: "Sessions",
    operation: "session.list",
    slots: SLOTS,
  },
} as const satisfies Record<
  Binding["source"],
  {
    readonly label: string;
    readonly operation: string;
    readonly slots: readonly Slot[];
  }
>;

/** The reads a widget needs, from the registry: what the panel shows a person before they keep it. */
export const needsOf = (widget: Widget): readonly string[] => [
  WIDGET_SOURCES[widget.data.source].operation,
];

/** The hue a status shows with: the person's, else the default. */
export const hueOf = (theme: Theme, status: StatusKey): Hue =>
  theme.status[status] ?? DEFAULT_HUES[status];

const hueProblemsOf = (theme: Theme): readonly string[] =>
  ATTENTION.flatMap((attention) =>
    STATUS_KEYS.filter(
      (status) =>
        status !== attention &&
        hueOf(theme, status) === hueOf(theme, attention),
    ).map(
      (status) =>
        `status "${status}" cannot share the hue of "${attention}" (${hueOf(theme, attention)})`,
    ),
  );

const widgetProblemsOf = (widgets: readonly Widget[]): readonly string[] => {
  const repeated = widgets
    .map(({ id }) => id)
    .filter((id, index, ids) => ids.indexOf(id) !== index);
  const misplaced = widgets.filter(
    (widget) =>
      !(WIDGET_SOURCES[widget.data.source].slots as readonly Slot[]).includes(
        widget.slot,
      ),
  );
  return [
    ...[...new Set(repeated)].map((id) => `two widgets are named "${id}"`),
    ...misplaced.map(
      ({ id, slot }) => `widget "${id}" cannot sit in the "${slot}" slot`,
    ),
  ];
};

/**
 * What is wrong with a whole document that each field alone cannot say: a
 * status that looks like a failure, two widgets with one name, a widget in a
 * slot its source does not allow. Empty when the document is sound.
 */
export const problemsOf = (config: ClientConfig): readonly string[] => [
  ...hueProblemsOf(config.theme),
  ...widgetProblemsOf(config.widgets),
  ...(config.widgets.length > MAX_WIDGETS
    ? [`a document holds ${String(MAX_WIDGETS)} widgets at most`]
    : []),
];

const decodeStrict = Schema.decodeUnknownResult(clientConfigSchema, {
  onExcessProperty: "error",
});

/**
 * An unknown value as a document, or the reason to refuse it. Unknown keys
 * are an error, not dropped: a document that says more than the schema knows
 * is not the document the person previewed.
 */
export const decodeConfig = (
  input: unknown,
): Result.Result<ClientConfig, string> => {
  const decoded = decodeStrict(input);
  if (Result.isFailure(decoded)) return Result.fail(decoded.failure.message);
  const [problem] = problemsOf(decoded.success);
  return problem === undefined
    ? Result.succeed(decoded.success)
    : Result.fail(problem);
};
