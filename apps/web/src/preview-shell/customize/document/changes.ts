import { Result, Schema } from "effect";

import {
  bindingSchema,
  type ClientConfig,
  DEFAULT_CONFIG,
  DEFAULT_HUES,
  densitySchema,
  fontSchema,
  type Hue,
  hueSchema,
  problemsOf,
  radiusSchema,
  RAIL_SECTIONS,
  type RailSection,
  railSectionSchema,
  railWidthSchema,
  slotSchema,
  STATUS_KEYS,
  type StatusKey,
  statusKeySchema,
  type Theme,
  titleSchema,
  type Widget,
  widgetIdSchema,
  widgetSchema,
  widgetSizeSchema,
  widgetViewSchema,
} from "./schema";

/**
 * One change to a person's interface, from a closed list. A person's own
 * control and a model's answer both speak this list and nothing else: each
 * change is one line in the preview, one entry in the history and one thing
 * to refuse. A patch over arbitrary paths would be none of those.
 */
export const changeSchema = Schema.Union([
  Schema.Struct({
    density: densitySchema,
    kind: Schema.Literal("set-density"),
  }),
  Schema.Struct({ font: fontSchema, kind: Schema.Literal("set-font") }),
  Schema.Struct({ kind: Schema.Literal("set-radius"), radius: radiusSchema }),
  Schema.Struct({
    /** Absent: back to the status's own hue. */
    hue: Schema.optionalKey(hueSchema),
    kind: Schema.Literal("set-status-hue"),
    status: statusKeySchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("move-rail-section"),
    section: railSectionSchema,
    /** The place it takes among the sections, 0 first. */
    to: Schema.Int.check(
      Schema.isBetween({ maximum: RAIL_SECTIONS.length - 1, minimum: 0 }),
    ),
  }),
  Schema.Struct({
    hidden: Schema.Boolean,
    kind: Schema.Literal("set-rail-section-hidden"),
    section: railSectionSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("set-rail-width"),
    /** Absent: back to the width this device last dragged it to. */
    width: Schema.optionalKey(railWidthSchema),
  }),
  Schema.Struct({ kind: Schema.Literal("add-widget"), widget: widgetSchema }),
  Schema.Struct({
    data: Schema.optionalKey(bindingSchema),
    id: widgetIdSchema,
    kind: Schema.Literal("update-widget"),
    size: Schema.optionalKey(widgetSizeSchema),
    slot: Schema.optionalKey(slotSchema),
    title: Schema.optionalKey(titleSchema),
    view: Schema.optionalKey(widgetViewSchema),
  }),
  Schema.Struct({ id: widgetIdSchema, kind: Schema.Literal("remove-widget") }),
  Schema.Struct({ kind: Schema.Literal("reset") }),
]);

export type Change = typeof changeSchema.Type;

/** The most changes one proposal carries. */
export const MAX_CHANGES = 20;

/** What a model (or its stand-in) answers a request with: the changes, and one line saying what they do. */
export const proposalSchema = Schema.Struct({
  changes: Schema.Array(changeSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MAX_CHANGES),
  ),
  summary: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
});

export type Proposal = typeof proposalSchema.Type;

const decodeStrict = Schema.decodeUnknownResult(proposalSchema, {
  onExcessProperty: "error",
});

/** An unknown answer as a proposal, or the reason to refuse it. One unknown change refuses the whole answer. */
export const decodeProposal = (
  input: unknown,
): Result.Result<Proposal, string> => {
  const decoded = decodeStrict(input);
  return Result.isFailure(decoded)
    ? Result.fail(decoded.failure.message)
    : Result.succeed(decoded.success);
};

const moved = (
  sections: readonly RailSection[],
  section: RailSection,
  to: number,
): readonly RailSection[] => {
  const rest = sections.filter((held) => held !== section);
  return [...rest.slice(0, to), section, ...rest.slice(to)];
};

const withWidget = (
  config: ClientConfig,
  id: string,
  /** What takes the widget's place: itself changed, or nothing. */
  update: (widget: Widget) => readonly Widget[],
): Result.Result<ClientConfig, string> =>
  config.widgets.some((widget) => widget.id === id)
    ? Result.succeed({
        ...config,
        widgets: config.widgets.flatMap((widget) =>
          widget.id === id ? update(widget) : [widget],
        ),
      })
    : Result.fail(`there is no widget named "${id}"`);

/** The changed status hues with one replaced; a hue equal to the status's own stays out. */
const statusWith = (
  held: Theme["status"],
  status: StatusKey,
  hue: Hue | undefined,
): Theme["status"] => {
  const of = (key: StatusKey) => {
    const next = key === status ? hue : held[key];
    return next === undefined || next === DEFAULT_HUES[key]
      ? {}
      : { [key]: next };
  };
  return STATUS_KEYS.reduce<Theme["status"]>(
    (hues, key) => ({ ...hues, ...of(key) }),
    {},
  );
};

type Applied = Result.Result<ClientConfig, string>;

type ChangeOf<TKind extends Change["kind"]> = Extract<
  Change,
  { readonly kind: TKind }
>;

const widgetChanged = (
  config: ClientConfig,
  change: ChangeOf<"add-widget" | "remove-widget" | "update-widget">,
): Applied => {
  switch (change.kind) {
    case "add-widget":
      return Result.succeed({
        ...config,
        widgets: [...config.widgets, change.widget],
      });
    case "remove-widget":
      return withWidget(config, change.id, () => []);
    case "update-widget":
      return withWidget(config, change.id, (widget) => [
        {
          ...widget,
          ...(change.data === undefined ? {} : { data: change.data }),
          ...(change.size === undefined ? {} : { size: change.size }),
          ...(change.slot === undefined ? {} : { slot: change.slot }),
          ...(change.title === undefined ? {} : { title: change.title }),
          ...(change.view === undefined ? {} : { view: change.view }),
        },
      ]);
  }
};

const railChanged = (
  { hidden, sections, width }: ClientConfig["layout"]["rail"],
  change: ChangeOf<
    "move-rail-section" | "set-rail-section-hidden" | "set-rail-width"
  >,
): ClientConfig["layout"]["rail"] => {
  const kept = width === undefined ? {} : { width };
  switch (change.kind) {
    case "move-rail-section":
      return {
        ...kept,
        hidden,
        sections: moved(sections, change.section, change.to),
      };
    case "set-rail-section-hidden":
      return {
        ...kept,
        hidden: change.hidden
          ? [...new Set([...hidden, change.section])]
          : hidden.filter((held) => held !== change.section),
        sections,
      };
    case "set-rail-width":
      return {
        hidden,
        sections,
        ...(change.width === undefined ? {} : { width: change.width }),
      };
  }
};

const themeChanged = (
  theme: Theme,
  change: ChangeOf<
    "set-density" | "set-font" | "set-radius" | "set-status-hue"
  >,
): Theme => {
  switch (change.kind) {
    case "set-density":
      return { ...theme, density: change.density };
    case "set-font":
      return { ...theme, font: change.font };
    case "set-radius":
      return { ...theme, radius: change.radius };
    case "set-status-hue":
      return {
        ...theme,
        status: statusWith(theme.status, change.status, change.hue),
      };
  }
};

/** One change applied to a document, or why this document cannot take it. */
const applyChange = (config: ClientConfig, change: Change): Applied => {
  switch (change.kind) {
    case "add-widget":
    case "remove-widget":
    case "update-widget":
      return widgetChanged(config, change);
    case "move-rail-section":
    case "set-rail-section-hidden":
    case "set-rail-width":
      return Result.succeed({
        ...config,
        layout: { rail: railChanged(config.layout.rail, change) },
      });
    case "reset":
      return Result.succeed(DEFAULT_CONFIG);
    case "set-density":
    case "set-font":
    case "set-radius":
    case "set-status-hue":
      return Result.succeed({
        ...config,
        theme: themeChanged(config.theme, change),
      });
  }
};

/**
 * The document after every change, or the first reason to refuse one. All or
 * nothing: the changes apply one after the other to a copy, and `problemsOf`
 * checks the whole document that results, since two sound changes can make
 * an unsound document.
 */
export const applyChanges = (
  config: ClientConfig,
  changes: readonly Change[],
): Result.Result<ClientConfig, string> => {
  const applied = changes.reduce<Result.Result<ClientConfig, string>>(
    (held, change) =>
      Result.isFailure(held) ? held : applyChange(held.success, change),
    Result.succeed(config),
  );
  if (Result.isFailure(applied)) return applied;
  const [problem] = problemsOf(applied.success);
  return problem === undefined ? applied : Result.fail(problem);
};

const STATUS_NAMES = {
  done: "Done",
  failed: "Failed",
  needsYou: "Needs you",
  running: "Running",
  unread: "Unread",
} as const;

const SECTION_NAMES = {
  agents: "Agents",
  goals: "Goals",
  inbox: "Inbox",
  routines: "Routines",
} as const;

const SLOT_NAMES = {
  rail: "the sidebar",
  ["rail-foot"]: "the bottom of the sidebar",
} as const;

const ORDINALS = ["first", "second", "third", "last"] as const;

/** The change as one line a person reads in the preview and the history. */
export const describeChange = (change: Change): string => {
  switch (change.kind) {
    case "add-widget":
      return `Add the "${change.widget.title}" widget to ${SLOT_NAMES[change.widget.slot]}`;
    case "move-rail-section":
      return `Move ${SECTION_NAMES[change.section]} ${ORDINALS[change.to] ?? "down"} in the sidebar`;
    case "remove-widget":
      return `Remove the "${change.id}" widget`;
    case "reset":
      return "Back to the default interface";
    case "set-density":
      return `Density: ${change.density}`;
    case "set-font":
      return `Font: ${change.font}`;
    case "set-radius":
      return `Corners: ${change.radius}`;
    case "set-rail-section-hidden":
      return `${change.hidden ? "Hide" : "Show"} ${SECTION_NAMES[change.section]} in the sidebar`;
    case "set-rail-width":
      return change.width === undefined
        ? "Sidebar width: as you last dragged it"
        : `Sidebar width: ${String(change.width)} px`;
    case "set-status-hue":
      return `${STATUS_NAMES[change.status]}: ${change.hue ?? DEFAULT_HUES[change.status]}`;
    case "update-widget":
      return `Change the "${change.id}" widget${change.slot === undefined ? "" : `: move it to ${SLOT_NAMES[change.slot]}`}`;
  }
};
