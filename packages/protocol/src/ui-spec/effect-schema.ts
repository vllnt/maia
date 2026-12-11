import * as Schema from "effect/Schema";

import { UI_SPEC_CATALOG } from "./catalog.js";

const { components, limits, slots, version } = UI_SPEC_CATALOG;
const board = components.TaskBoard;
const lane = components.TaskLane;

/** An element key: lower-case words, at most 64 characters. */
const KEY = /^[a-z][a-z0-9_-]{0,63}$/u;

const key = Schema.String.check(Schema.isPattern(KEY));
const empty = Schema.Record(Schema.String, Schema.Never);
const actionsOf = <const T extends readonly [string, ...string[]]>(
  allowed: T,
) =>
  Schema.Array(Schema.Literals(allowed)).check(
    Schema.isMaxLength(allowed.length),
  );

const element = Schema.Union([
  Schema.Struct({
    actions: actionsOf(board.actions),
    children: Schema.Array(key).check(Schema.isMaxLength(limits.maxChildren)),
    props: empty,
    query: Schema.Literals(board.queries),
    type: Schema.Literal("TaskBoard"),
  }),
  Schema.Struct({
    actions: actionsOf(lane.actions),
    children: Schema.Tuple([]),
    props: Schema.Struct({ lane: Schema.Literals(lane.props.lane) }),
    type: Schema.Literal("TaskLane"),
  }),
]);

type Element = typeof element.Type;
type Spec = {
  readonly elements: Readonly<Record<string, Element>>;
  readonly root: string;
  readonly slot: (typeof slots)[number];
};

/** The element under `name`, read as an own property, never an inherited one. */
const elementOf = (spec: Spec, name: string): Element | undefined =>
  Object.hasOwn(spec.elements, name) ? spec.elements[name] : undefined;

/** The walk from the root: the spec and every element key reached so far. */
type Walk = { readonly seen: Set<string>; readonly spec: Spec };

/**
 * Walks the tree from `key` and records each element it reaches. Returns
 * the first missing, repeated or too deep element as the problem.
 */
const shapeProblemOf = (
  walk: Walk,
  key: string,
  depth: number,
): string | undefined => {
  if (depth > limits.maxDepth)
    return `A spec nests at most ${String(limits.maxDepth)} levels; "${key}" is at level ${String(depth)}.`;
  if (walk.seen.has(key))
    return `Element "${key}" is used twice; each element has one parent.`;
  const current = elementOf(walk.spec, key);
  if (current === undefined)
    return `Element "${key}" is named but not defined.`;
  walk.seen.add(key);
  return current.children
    .map((child) => shapeProblemOf(walk, child, depth + 1))
    .find((problem) => problem !== undefined);
};

/** What breaks the rules of one element's component, if anything. */
const elementProblemOf = (
  spec: Spec,
  name: string,
  current: Element,
): string | undefined => {
  const allowed: readonly string[] = components[current.type].children;
  const held = current.children.map((child) => elementOf(spec, child));
  const refused = held.find(
    (child) => child !== undefined && !allowed.includes(child.type),
  );
  if (refused !== undefined)
    return `${current.type} "${name}" cannot hold a ${refused.type}.`;
  if (new Set(current.actions).size !== current.actions.length)
    return `Element "${name}" names an action twice.`;
  const lanes = held.flatMap((child) =>
    child?.type === "TaskLane" ? [child.props.lane] : [],
  );
  if (new Set(lanes).size !== lanes.length)
    return `${current.type} "${name}" shows a lane twice.`;
  return undefined;
};

/** Returns the slot problem of the root's component, if any. */
const slotProblemOf = (spec: Spec): string | undefined => {
  const root = elementOf(spec, spec.root);
  if (root === undefined) return undefined;
  const fills: readonly string[] = components[root.type].slots;
  return fills.includes(spec.slot)
    ? undefined
    : `${root.type} cannot fill the ${spec.slot} slot.`;
};

/** Returns why the decoded spec fails a bound or rule; undefined when none fails. */
const specProblemOf = (spec: Spec): string | undefined => {
  const keys = Object.keys(spec.elements);
  if (keys.length > limits.maxElements)
    return `A spec holds at most ${String(limits.maxElements)} elements; this one holds ${String(keys.length)}.`;
  if (!keys.every((name) => KEY.test(name)))
    return `Every element key must match ${KEY.source}.`;
  const walk: Walk = { seen: new Set<string>(), spec };
  const shape = shapeProblemOf(walk, spec.root, 1);
  if (shape !== undefined) return shape;
  const orphan = keys.find((name) => !walk.seen.has(name));
  if (orphan !== undefined)
    return `Element "${orphan}" is not reachable from the root.`;
  return (
    slotProblemOf(spec) ??
    Object.entries(spec.elements)
      .map(([name, current]) => elementProblemOf(spec, name, current))
      .find((problem) => problem !== undefined)
  );
};

/**
 * A UI spec: one slot, a root element and a flat map of elements by key.
 * Each element names a catalog component, its exact props, its child keys,
 * the read operation its query binds (input comes from the slot's context)
 * and the operations its actions may run. The root's component must allow
 * the slot. Unknown components, slots, props or operations, and specs over
 * the catalog bounds, fail decode.
 */
export const uiSpecEffectSchema = Schema.Struct({
  catalog: Schema.Literal(version),
  /** Unconstrained keys keep a bad key visible to the bound check. */
  elements: Schema.Record(Schema.String, element),
  root: key,
  slot: Schema.Literals(slots),
}).check(Schema.makeFilter(specProblemOf));
