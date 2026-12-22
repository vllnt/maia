import { Context, Data, Effect, Layer } from "effect";

import { STATE_WORDS } from "../../../words";
import {
  type Change,
  type ClientConfig,
  type Hue,
  HUES,
  RAIL_SECTIONS,
  RAIL_WIDTH,
  type RailSection,
  SESSION_STATUSES,
  type Slot,
  type StatusKey,
  type Widget,
} from "../document";

/** The request asks for something the changes cannot say. */
export class NotUnderstood extends Data.TaggedError("NotUnderstood")<{
  readonly request: string;
}> {}

/** The proposer could not answer: the model or the Node refused, in its words. */
export class ProposerUnavailable extends Data.TaggedError(
  "ProposerUnavailable",
)<{ readonly text: string }> {}

export type ProposeFault = NotUnderstood | ProposerUnavailable;

/**
 * Turns a person's request into a proposal. The answer is `unknown` on
 * purpose: a model wrote it, and the store decodes it with the same schema
 * whoever answered, so a model's answer gets no more trust than a
 * stranger's.
 */
export type ProposerService = {
  readonly propose: (
    request: string,
    config: ClientConfig,
  ) => Effect.Effect<unknown, ProposeFault>;
};

export class Proposer extends Context.Service<Proposer, ProposerService>()(
  "@maiaos/web/Proposer",
) {}

const HUE_WORDS: Readonly<Record<string, Hue>> = {
  ...Object.fromEntries(HUES.map((hue) => [hue, hue])),
  gray: "grey",
  purple: "violet",
  yellow: "amber",
};

const STATUS_WORDS: readonly (readonly [RegExp, StatusKey])[] = [
  [/\brunning\b/u, "running"],
  [/\b(?:needs? (?:you|me)|waiting)\b/u, "needsYou"],
  [/\bunread\b/u, "unread"],
  [/\b(?:fail(?:ed|ing|ures?)?|errors?)\b/u, "failed"],
  [/\b(?:done|finished)\b/u, "done"],
];

/** The words a person may use for a rail row besides its id: the rail shows `goals` as Tasks. */
const SECTION_ALIASES: Readonly<Record<string, RailSection>> = {
  tasks: "goals",
};

const SECTION_WORD = `(${[...RAIL_SECTIONS, ...Object.keys(SECTION_ALIASES)].join("|")})`;

const sectionOf = (word: string | undefined): RailSection | undefined =>
  (word === undefined ? undefined : SECTION_ALIASES[word]) ??
  RAIL_SECTIONS.find((section) => section === word);

const hueIn = (text: string): Hue | undefined =>
  Object.entries(HUE_WORDS).find(([word]) =>
    new RegExp(String.raw`\b${word}\b`, "u").test(text),
  )?.[1];

const statusIn = (text: string): StatusKey | undefined =>
  STATUS_WORDS.find(([pattern]) => pattern.test(text))?.[1];

/** The theme words a request may hold, each with the change it means. */
const THEME_PHRASES: readonly (readonly [RegExp, Change])[] = [
  [
    /(?<!\bless )\b(?:dens|compact|tight)/u,
    { density: "compact", kind: "set-density" },
  ],
  [
    /\b(?:comfortable|roomy|spacious|less dens|more space)/u,
    { density: "comfortable", kind: "set-density" },
  ],
  [/\bround/u, { kind: "set-radius", radius: "round" }],
  [/\b(?:square|sharp)/u, { kind: "set-radius", radius: "square" }],
  [/\bsans\b/u, { font: "sans", kind: "set-font" }],
  [/\bmono/u, { font: "mono", kind: "set-font" }],
];

/** A colour for a status, unless the request is about a widget. */
const statusHueChangesOf = (text: string): readonly Change[] => {
  const hue = hueIn(text);
  const status = statusIn(text);
  return hue === undefined ||
    status === undefined ||
    /\b(?:widget|tile|panel|lists?)\b/u.test(text)
    ? []
    : [{ hue, kind: "set-status-hue", status }];
};

const themeChangesOf = (text: string): readonly Change[] => [
  ...THEME_PHRASES.filter(([pattern]) => pattern.test(text)).map(
    ([, change]) => change,
  ),
  ...statusHueChangesOf(text),
];

const placeOf = (
  text: string,
  section: RailSection,
  sections: readonly RailSection[],
): number | undefined => {
  if (/\b(?:first|top)\b/u.test(text)) return 0;
  if (/\b(?:last|bottom)\b/u.test(text)) return sections.length - 1;
  const relative = new RegExp(
    String.raw`\b(above|before|below|after|under) ${SECTION_WORD}\b`,
    "u",
  ).exec(text);
  const anchor = sectionOf(relative?.[2]);
  if (anchor === undefined || anchor === section) return;
  const rest = sections.filter((held) => held !== section);
  const at = rest.indexOf(anchor);
  return /above|before/u.test(relative?.[1] ?? "") ? at : at + 1;
};

const STEP = 40;

const widthChangesOf = (
  text: string,
  config: ClientConfig,
): readonly Change[] => {
  if (!/\b(?:sidebar|rail)\b/u.test(text)) return [];
  const width = config.layout.rail.width ?? 264;
  if (/\b(?:wider|larger|bigger)\b/u.test(text))
    return [
      {
        kind: "set-rail-width",
        width: Math.min(RAIL_WIDTH.maximum, width + STEP),
      },
    ];
  if (/\b(?:narrower|smaller|thinner|slimmer)\b/u.test(text))
    return [
      {
        kind: "set-rail-width",
        width: Math.max(RAIL_WIDTH.minimum, width - STEP),
      },
    ];
  return [];
};

/** The sidebar row a request names after one of these verbs. */
const sectionAfter = (text: string, verbs: string): RailSection | undefined =>
  sectionOf(
    new RegExp(String.raw`\b(?:${verbs}) (?:the )?${SECTION_WORD}\b`, "u").exec(
      text,
    )?.[1],
  );

const hiddenChangesOf = (text: string): readonly Change[] => {
  const hide = sectionAfter(text, "hide|remove");
  const show = sectionAfter(text, "show|unhide|bring back");
  return [
    ...(hide === undefined
      ? []
      : [
          {
            hidden: true,
            kind: "set-rail-section-hidden",
            section: hide,
          } as const,
        ]),
    ...(show === undefined
      ? []
      : [
          {
            hidden: false,
            kind: "set-rail-section-hidden",
            section: show,
          } as const,
        ]),
  ];
};

const moveChangesOf = (
  text: string,
  config: ClientConfig,
): readonly Change[] => {
  const move = sectionAfter(text, "move|put");
  if (move === undefined) return [];
  const to = placeOf(text, move, config.layout.rail.sections);
  return to === undefined
    ? []
    : [{ kind: "move-rail-section", section: move, to }];
};

const layoutChangesOf = (
  text: string,
  config: ClientConfig,
): readonly Change[] => [
  ...hiddenChangesOf(text),
  ...moveChangesOf(text, config),
  ...widthChangesOf(text, config),
];

/** The Session statuses a request names: "failing" as `failed`, "waiting" as `needs-you`. */
const sessionStatusesIn = (text: string): Widget["data"]["status"] => {
  const named = SESSION_STATUSES.filter((status) => {
    switch (status) {
      case "done":
        return /\b(?:done|finished)\b/u.test(text);
      case "failed":
        return /\bfail/u.test(text);
      case "idle":
        return /\bidle\b/u.test(text);
      case "needs-you":
        return /\b(?:needs? (?:you|me)|waiting)\b/u.test(text);
      case "running":
        return /\brunning\b/u.test(text);
      case "unread":
        return /\bunread\b/u.test(text);
    }
  });
  return named.length === 0 ? undefined : named;
};

const slotIn = (text: string): Slot | undefined => {
  if (/\b(?:bottom|foot|below (?:the )?projects)\b/u.test(text))
    return "rail-foot";
  return /\b(?:top|above (?:the )?projects)\b/u.test(text) ? "rail" : undefined;
};

const TITLES = {
  done: `${STATE_WORDS.finished} Sessions`,
  failed: `${STATE_WORDS.failed} Sessions`,
  idle: `${STATE_WORDS.ready} Sessions`,
  ["needs-you"]: "Sessions waiting on you",
  running: `${STATE_WORDS.working} Sessions`,
  unread: "Unread Sessions",
} as const;

const widgetOf = (text: string): Widget => {
  const status = sessionStatusesIn(text) ?? ["running"];
  const [first = "running"] = status;
  const asList = /\b(?:lists?|panel|rows)\b/u.test(text);
  return {
    data: { source: "sessions", status },
    id: `sessions-${status.join("-")}`.slice(0, 32),
    size: { desktop: "tile", phone: "line", tablet: "tile" },
    slot: slotIn(text) ?? "rail",
    title: status.length === 1 ? TITLES[first] : "Sessions",
    view: asList ? { kind: "list", max: 5 } : { kind: "count" },
  };
};

/** The widget a request talks about: the one whose status it names, else the single one. */
const heldWidgetOf = (
  text: string,
  { widgets }: ClientConfig,
): undefined | Widget => {
  const wanted = `sessions-${(sessionStatusesIn(text) ?? []).join("-")}`;
  return (
    widgets.find(({ id }) => id === wanted) ??
    (widgets.length === 1 ? widgets[0] : undefined)
  );
};

const widgetUpdateOf = (text: string, held: Widget): readonly Change[] => {
  const slot = slotIn(text);
  const asList = /\b(?:lists?|rows)\b/u.test(text);
  const asCount = /\b(?:count|number|compact|one line)\b/u.test(text);
  if (slot === undefined && !asList && !asCount) return [];
  return [
    {
      id: held.id,
      kind: "update-widget",
      ...(slot === undefined ? {} : { slot }),
      ...(asList ? { view: { kind: "list", max: 5 } as const } : {}),
      ...(asCount && !asList ? { view: { kind: "count" } as const } : {}),
    },
  ];
};

const widgetChangesOf = (
  text: string,
  config: ClientConfig,
): readonly Change[] => {
  if (!/\b(?:widget|tile|panel|list|sessions)\b/u.test(text)) return [];
  if (!/\bsessions?\b|\bwidget\b|\btile\b/u.test(text)) return [];
  const held = heldWidgetOf(text, config);
  if (/\b(?:remove|delete|drop)\b/u.test(text))
    return held === undefined ? [] : [{ id: held.id, kind: "remove-widget" }];
  const adds = /\b(?:add|create|new|show me|list|give me)\b/u.test(text);
  const widget = widgetOf(text);
  if (adds && !config.widgets.some(({ id }) => id === widget.id))
    return [{ kind: "add-widget", widget }];
  return held === undefined ? [] : widgetUpdateOf(text, held);
};

/**
 * The changes a plain request asks for, from a small phrase book: density,
 * corners, font, a status colour, the rail's rows and width, and the
 * Sessions widget. It reads the words and nothing else, so the same request
 * always gives the same proposal; a real model replaces it behind the same
 * service once the Node can answer with structured output.
 */
export const changesFor = (
  request: string,
  config: ClientConfig,
): readonly Change[] => {
  const text = request.toLowerCase();
  if (/\b(?:reset|start over|back to (?:the )?default)/u.test(text))
    return [{ kind: "reset" }];
  const widgets = widgetChangesOf(text, config);
  return [
    ...(widgets.length === 0 ? themeChangesOf(text) : []),
    ...layoutChangesOf(text, config),
    ...widgets,
  ];
};

/** The phrase book as a proposer: deterministic, offline, used by the tests and until the Node has a model call for this. */
export const phraseBookProposer: ProposerService = {
  propose: (request, config) => {
    const changes = changesFor(request, config);
    return changes.length === 0
      ? Effect.fail(new NotUnderstood({ request }))
      : Effect.succeed({ changes, summary: request.trim().slice(0, 200) });
  },
};

export const phraseBookProposerLayer = Layer.succeed(
  Proposer,
  phraseBookProposer,
);
