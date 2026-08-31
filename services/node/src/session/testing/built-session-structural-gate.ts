import { Effect, type SchemaError } from "effect";

export class BuiltSessionStructuralError extends TypeError {
  readonly _tag = "BuiltSessionStructuralError";
}

export type BuiltSessionDecoderError =
  BuiltSessionStructuralError | SchemaError.SchemaError;

type PlainDataShape =
  | {
      readonly accept: (value: unknown) => boolean;
      readonly kind: "opaque";
    }
  | {
      readonly fields: Readonly<Record<string, PlainDataShape>>;
      readonly kind: "record";
    }
  | {
      readonly item: PlainDataShape;
      readonly kind: "array";
      readonly maximumItems: number;
    }
  | { readonly kind: "any" }
  | {
      readonly kind: "dictionary";
      readonly maximumKeys: number;
      readonly value: PlainDataShape;
    }
  | { readonly kind: "scalar" };

type WalkState = {
  readonly ancestors: WeakSet<object>;
  bytes: number;
  nodes: number;
  objectKeys: number;
};

type WalkInput = {
  readonly depth: number;
  readonly shape: PlainDataShape;
  readonly state: WalkState;
  readonly value: unknown;
};

const limits = Object.freeze({
  arrayItems: 64 * 1024,
  bytes: 256 * 1024,
  depth: 16,
  nodes: 132 * 1024,
  objectKeys: 1024,
});

const scalarShape: PlainDataShape = Object.freeze({ kind: "scalar" });
const anyShape: PlainDataShape = Object.freeze({ kind: "any" });

export const plainDataShape = Object.freeze({
  any: anyShape,
  array: (
    item: PlainDataShape = scalarShape,
    maximumItems: number = limits.arrayItems,
  ): PlainDataShape => Object.freeze({ item, kind: "array", maximumItems }),
  dictionary: (
    value: PlainDataShape = scalarShape,
    maximumKeys: number = limits.objectKeys,
  ): PlainDataShape =>
    Object.freeze({ kind: "dictionary", maximumKeys, value }),
  opaque: (accept: (value: unknown) => boolean): PlainDataShape =>
    Object.freeze({ accept, kind: "opaque" }),
  record: (
    fields: Readonly<Record<string, PlainDataShape | undefined>>,
  ): PlainDataShape =>
    Object.freeze({
      fields: Object.freeze(
        Object.fromEntries(
          Object.entries(fields).map(([key, shape]) => [
            key,
            shape ?? scalarShape,
          ]),
        ),
      ),
      kind: "record",
    }),
  scalar: scalarShape,
});

const accountBytes = (state: WalkState, value: string): void => {
  const remaining = limits.bytes - state.bytes;
  const bytes =
    value.length > remaining ? remaining + 1 : Buffer.byteLength(value, "utf8");
  if (bytes > remaining)
    throw new BuiltSessionStructuralError("Plain data exceeds its byte bound.");
  state.bytes += bytes;
};

const enterNode = (state: WalkState, depth: number): void => {
  state.nodes += 1;
  if (depth > limits.depth || state.nodes > limits.nodes) {
    throw new BuiltSessionStructuralError(
      "Plain data exceeds its node or depth bound.",
    );
  }
};

const enterObject = (
  state: WalkState,
  value: object,
  keyCount: number,
): void => {
  if (state.ancestors.has(value)) {
    throw new BuiltSessionStructuralError("Plain data cannot contain cycles.");
  }
  state.objectKeys += keyCount;
  if (state.objectKeys > limits.objectKeys) {
    throw new BuiltSessionStructuralError(
      "Plain data exceeds its object-key bound.",
    );
  }
  state.ancestors.add(value);
};

const dataEntries = (
  value: object,
): readonly (readonly [string, PropertyDescriptor])[] => {
  const keys = Reflect.ownKeys(value);
  if (keys.some((key) => typeof key === "symbol")) {
    throw new BuiltSessionStructuralError(
      "Plain data cannot contain symbol keys.",
    );
  }
  return (keys as string[]).map((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor)) {
      throw new BuiltSessionStructuralError(
        "Plain data requires data properties only.",
      );
    }
    return [key, descriptor] as const;
  });
};

const copyScalar = (value: unknown, state: WalkState): unknown => {
  if (value === null || value === undefined || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    accountBytes(state, value);
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) return value;
  throw new BuiltSessionStructuralError(
    "Plain data contains an invalid scalar value.",
  );
};

const checkedArrayIndex = (key: string, length: number): number => {
  const index = Number(key);
  if (
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index >= length ||
    String(index) !== key
  ) {
    throw new BuiltSessionStructuralError(
      "Plain data arrays cannot contain extra keys.",
    );
  }
  return index;
};

const arrayValues = (
  entries: readonly (readonly [string, PropertyDescriptor])[],
  length: number,
): ReadonlyMap<number, unknown> =>
  entries.reduce<Map<number, unknown>>((indexed, [key, descriptor]) => {
    if (key !== "length")
      indexed.set(checkedArrayIndex(key, length), descriptor.value);
    return indexed;
  }, new Map());

const inspectArray = (input: WalkInput, value: readonly unknown[]) => {
  if (Object.getPrototypeOf(value) !== Array.prototype) {
    throw new BuiltSessionStructuralError(
      "Plain data cannot contain array subclasses.",
    );
  }
  const shape = input.shape.kind === "array" ? input.shape : undefined;
  const maximum = shape?.maximumItems ?? limits.arrayItems;
  if (!Number.isSafeInteger(value.length) || value.length > maximum) {
    throw new BuiltSessionStructuralError(
      "Plain data array length exceeds its bound.",
    );
  }
  const entries = dataEntries(value);
  if (entries.length !== value.length + 1) {
    throw new BuiltSessionStructuralError("Plain data requires dense arrays.");
  }
  enterObject(input.state, value, value.length);
  const indexed = arrayValues(entries, value.length);
  if (indexed.size !== value.length) {
    throw new BuiltSessionStructuralError("Plain data requires dense arrays.");
  }
  return { indexed, itemShape: shape?.item ?? anyShape };
};

const copyArray = (input: WalkInput): readonly unknown[] => {
  const value = input.value as readonly unknown[];
  const { indexed, itemShape } = inspectArray(input, value);
  const output = Array.from({ length: value.length }, (_, index) =>
    copyValue({
      depth: input.depth + 1,
      shape: itemShape,
      state: input.state,
      value: indexed.get(index),
    }),
  );
  input.state.ancestors.delete(value);
  return Object.freeze(output);
};

const childShape = (shape: PlainDataShape, key: string): PlainDataShape => {
  if (shape.kind === "record") {
    const child = shape.fields[key];
    if (child === undefined) {
      throw new BuiltSessionStructuralError(
        "Plain data record contains an excess key.",
      );
    }
    return child;
  }
  return shape.kind === "dictionary" ? shape.value : anyShape;
};

const defineCopiedEntry = (
  output: Record<string, unknown>,
  input: WalkInput,
  entry: readonly [string, PropertyDescriptor],
): Record<string, unknown> => {
  const [key, descriptor] = entry;
  accountBytes(input.state, key);
  Object.defineProperty(output, key, {
    configurable: false,
    enumerable: descriptor.enumerable ?? false,
    value: copyValue({
      depth: input.depth + 1,
      shape: childShape(input.shape, key),
      state: input.state,
      value: descriptor.value,
    }),
    writable: false,
  });
  return output;
};

const copyRecord = (input: WalkInput): Readonly<Record<string, unknown>> => {
  const value = input.value as object;
  const prototype = Object.getPrototypeOf(value) as null | object;
  if (prototype !== Object.prototype && prototype !== null) {
    throw new BuiltSessionStructuralError(
      "Plain data requires plain or null prototypes.",
    );
  }
  const entries = dataEntries(value);
  const maximum =
    input.shape.kind === "dictionary"
      ? input.shape.maximumKeys
      : limits.objectKeys;
  if (entries.length > maximum) {
    throw new BuiltSessionStructuralError(
      "Plain data record exceeds its key bound.",
    );
  }
  enterObject(input.state, value, entries.length);
  const output = entries.reduce<Record<string, unknown>>(
    (copy, entry) => defineCopiedEntry(copy, input, entry),
    Object.create(prototype) as unknown as Record<string, unknown>,
  );
  input.state.ancestors.delete(value);
  return Object.freeze(output);
};

const copyObject = (input: WalkInput): unknown => {
  const { shape, value } = input;
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
    throw new BuiltSessionStructuralError(
      "Plain data cannot contain typed arrays or buffers.",
    );
  }
  if (Array.isArray(value)) {
    if (shape.kind !== "array" && shape.kind !== "any") {
      throw new BuiltSessionStructuralError(
        "Plain data contains an unexpected array.",
      );
    }
    return copyArray(input);
  }
  if (
    shape.kind === "record" ||
    shape.kind === "dictionary" ||
    shape.kind === "any"
  ) {
    return copyRecord(input);
  }
  throw new BuiltSessionStructuralError(
    "Plain data contains an unexpected record.",
  );
};

const copyValue = (input: WalkInput): unknown => {
  enterNode(input.state, input.depth);
  if (input.shape.kind === "opaque") {
    if (input.value === undefined || input.shape.accept(input.value))
      return input.value;
    throw new BuiltSessionStructuralError(
      "Plain data contains an invalid opaque value.",
    );
  }
  return typeof input.value === "object" && input.value !== null
    ? copyObject(input)
    : copyScalar(input.value, input.state);
};

const copy = (input: unknown, shape: PlainDataShape): unknown =>
  copyValue({
    depth: 0,
    shape,
    state: { ancestors: new WeakSet(), bytes: 0, nodes: 0, objectKeys: 0 },
    value: input,
  });

export const copyBoundedPlainData = <TValue>(value: TValue): TValue =>
  copy(value, anyShape) as TValue;

export const gateBoundedPlainData = (
  input: unknown,
  shape: PlainDataShape,
): Effect.Effect<unknown, BuiltSessionStructuralError> =>
  Effect.try({
    catch: () =>
      new BuiltSessionStructuralError(
        "The plain-data structural gate rejected input.",
      ),
    try: () => copy(input, shape),
  });
