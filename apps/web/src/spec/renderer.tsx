/**
 * The web projection of a UI spec: a json-render registry with one React
 * component per catalog component. Components render and hold no state;
 * the screen that hosts the spec binds its data and actions.
 */

import type { Spec } from "@json-render/core";
import { defineRegistry, JSONUIProvider, Renderer } from "@json-render/react";
import { Predicate } from "effect";

import { catalog } from "./catalog";
import { type Lane, LANE_TITLES } from "./text";

const isLane = (value: unknown): value is Lane =>
  typeof value === "string" && Object.hasOwn(LANE_TITLES, value);

const laneOf = (props: unknown): Lane | undefined =>
  Predicate.hasProperty(props, "lane") && isLane(props.lane)
    ? props.lane
    : undefined;

/** The React component of every catalog component, keyed by name. */
export const { registry } = defineRegistry(catalog, {
  components: {
    ["TaskBoard"]: ({ children }) => (
      <section
        aria-label="Tasks board"
        className="flex gap-3 overflow-x-auto"
        data-spec="TaskBoard"
      >
        {children}
      </section>
    ),
    ["TaskLane"]: ({ props }) => {
      const lane = laneOf(props);
      return lane === undefined ? null : (
        <section
          aria-label={`${LANE_TITLES[lane]} lane`}
          className="flex min-w-56 flex-col gap-2"
          data-lane={lane}
          data-spec="TaskLane"
        >
          <h3 className="text-sm font-medium">{LANE_TITLES[lane]}</h3>
        </section>
      );
    },
  },
});

/** Renders a spec view that `readSpec` accepted. */
export const SpecView = ({ view }: { readonly view: Spec }) => (
  <JSONUIProvider registry={registry}>
    <Renderer registry={registry} spec={view} />
  </JSONUIProvider>
);
