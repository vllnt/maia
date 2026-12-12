import { UI_SPEC_CATALOG, type UiSpec } from "@maiaos/protocol";

/** A slot of the shell: one of the protocol's static, versioned slot list. */
export type ShellSlotId = UiSpec["slot"];

/**
 * How full a slot may be: `single` holds one feature (a page, a panel, the
 * palette); the other holds every feature registered for it, in
 * registration order (chips, widgets).
 */
export type Occupancy = "many" | "single";

/**
 * Where the shell places each protocol slot, and its occupancy. The keys
 * are the protocol's slots, no more and no fewer: `satisfies` refuses a
 * missing or an unknown one at compile time, and `slotProblemsOf` at test
 * time.
 */
export const SHELL_SLOT_PLACEMENTS = {
  /** Over the composer of a chat that holds a Session. */
  ["composer.chip"]: "many",
  /** A Workspace's Home page. */
  ["home.widget"]: "many",
  /** The centre: the screen the address names. */
  ["navigation.page"]: "single",
  /** A section inside the page in the centre. */
  ["page.section"]: "many",
  /** The launcher overlay (Mod+K). */
  ["palette.command"]: "single",
  /** The right or bottom dock's Session pane. */
  ["panel.session"]: "single",
  /** The Task drawer over the page under it. */
  ["panel.task"]: "single",
  /** Inline in a chat's transcript. */
  ["preview.inline"]: "many",
  /** A Session row's menu. */
  ["session.row-action"]: "many",
  /** The section pane of the Settings frame. */
  ["settings.page"]: "single",
} as const satisfies Readonly<Record<ShellSlotId, Occupancy>>;

/** The protocol's slot list, as the shell reads it. */
export const PROTOCOL_SLOTS: readonly string[] = UI_SPEC_CATALOG.slots;

/** A feature's claim on a slot, as the registry declares it. */
export type SlotClaim = { readonly feature: string; readonly slot: string };

/** Each feature a registry names, with the slot it claims. */
export const claimsOf = (
  registry: Readonly<
    Record<string, readonly { readonly feature: string }[] | undefined>
  >,
): readonly SlotClaim[] =>
  Object.entries(registry).flatMap(([slot, occupants = []]) =>
    occupants.map(({ feature }) => ({ feature, slot })),
  );

/** What `slotProblemsOf` checks: the protocol list against the shell's own. */
export type SlotWiring = {
  readonly claims: readonly SlotClaim[];
  readonly placements: Readonly<Record<string, Occupancy>>;
  readonly protocol: readonly string[];
  /** The slot ids the shell's source renders (`<ShellSlot id="…">`). */
  readonly rendered: readonly string[];
};

const unknownOf = (ids: readonly string[], protocol: readonly string[]) =>
  [...new Set(ids)]
    .filter((id) => !protocol.includes(id))
    .map((id) => `${id} is not a protocol slot.`);

const crowdedOf = (
  claims: readonly SlotClaim[],
  placements: Readonly<Record<string, Occupancy>>,
) =>
  Object.entries(placements)
    .filter(([, occupancy]) => occupancy === "single")
    .map(([slot]) => ({
      features: claims
        .filter((claim) => claim.slot === slot)
        .map(({ feature }) => feature),
      slot,
    }))
    .filter(({ features }) => features.length > 1)
    .map(
      ({ features, slot }) =>
        `${slot} holds one feature, and ${features.join(", ")} claim it.`,
    );

/**
 * Every way the shell's slots disagree with the protocol's list, in words:
 * a protocol slot with no shell placement, an id the shell places, renders
 * or registers that the list does not hold, a single-occupancy slot that
 * two features claim, and a claimed slot the shell never renders. None when
 * they agree.
 */
export const slotProblemsOf = ({
  claims,
  placements,
  protocol,
  rendered,
}: SlotWiring): readonly string[] => [
  ...protocol
    .filter((id) => !Object.hasOwn(placements, id))
    .map((id) => `${id} has no shell placement.`),
  ...unknownOf(
    [
      ...Object.keys(placements),
      ...rendered,
      ...claims.map(({ slot }) => slot),
    ],
    protocol,
  ),
  ...crowdedOf(claims, placements),
  ...[...new Set(claims.map(({ slot }) => slot))]
    .filter((slot) => !rendered.includes(slot))
    .map((slot) => `${slot} is claimed, and the shell renders it nowhere.`),
];
