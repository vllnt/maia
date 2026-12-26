import type { Route } from "../../../src/preview-shell/frame/routes/address/address.ts";

export type RouteKind = Route["kind"];

/**
 * Where the UI runs (D-381): apps/web is the one UI the browser, the
 * desktop shell and the mobile shell all host, from the same export.
 */
export type Host = "browser" | "desktop" | "mobile";

/** The Playwright projects of `config/playwright.config.ts`, by name. */
export type Viewport = "desktop" | "mobile" | "tablet" | "tablet-landscape";

export type Flow = {
  readonly hosts: readonly Host[];
  readonly id: string;
  /** The live registry operations the flow reads or writes. */
  readonly operations: readonly string[];
  readonly routeKinds: readonly RouteKind[];
  readonly title: string;
  /** The flow on the owner's review page (F1 to F13). */
  readonly userFlow: `F${number}`;
  readonly viewports: readonly Viewport[];
};

type FlowFields = Omit<Flow, "hosts" | "viewports"> &
  Partial<Pick<Flow, "hosts" | "viewports">>;

const EVERY_HOST: readonly Host[] = ["browser", "desktop", "mobile"];
/** A state the native shells alone reach; the shared UI draws it. */
export const NATIVE = {
  hosts: ["desktop", "mobile"],
  viewports: ["desktop", "mobile"],
} as const;

/**
 * A flow of the shell: every host, every viewport. A flow the mobile shell
 * hosts includes the phone width (390x844).
 */
export const shell = (flow: FlowFields): Flow => ({
  hosts: EVERY_HOST,
  viewports: ["desktop", "tablet-landscape", "tablet", "mobile"],
  ...flow,
});

/** A flow of the older pages: the config runs them at desktop and phone widths. */
export const older = (flow: Omit<FlowFields, "routeKinds">): Flow => ({
  hosts: EVERY_HOST,
  routeKinds: [],
  viewports: ["desktop", "mobile"],
  ...flow,
  title: `Older pages: ${flow.title}`,
});
