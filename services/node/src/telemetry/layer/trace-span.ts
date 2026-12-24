import { type Exit, Option, Tracer } from "effect";

import { formatTimestamp, spanOutcome } from "./format.js";
import {
  MAX_ARRAY_ITEMS,
  MAX_OBJECT_ENTRIES,
  MAX_STRING_LENGTH,
  SCHEMA_VERSION,
  SENSITIVE_KEY,
} from "./limits.js";
import {
  makeSanitizationBudget,
  sanitizeSpanValue,
  sanitizeString,
  truncate,
} from "./sanitize.js";

type TraceRecordInput = {
  readonly component: string;
  readonly endTime: bigint;
  readonly exit: Exit.Exit<unknown, unknown>;
  readonly span: RecordingSpan;
};

const traceRecord = (input: TraceRecordInput) =>
  new Map<string, unknown>([
    ["attributes", input.span.attributes],
    ["component", input.component],
    ["droppedAttributes", input.span.droppedAttributes],
    ["droppedEvents", input.span.droppedEvents],
    ["droppedLinks", input.span.droppedLinks],
    ["durationMs", Number(input.endTime - input.span.startTime) / 1_000_000],
    [
      "events",
      input.span.recordedEvents.map(
        ([name, startTime, attributes]) =>
          new Map<string, unknown>([
            ["attributes", attributes],
            ["name", name],
            ["offsetMs", Number(startTime - input.span.startTime) / 1_000_000],
          ]),
      ),
    ],
    ["kind", input.span.kind],
    ["name", input.span.name],
    ["outcome", spanOutcome(input.exit)],
    ["parentSpanId", Option.getOrUndefined(input.span.parent)?.spanId],
    ["recordType", "trace"],
    ["schemaVersion", SCHEMA_VERSION],
    ["spanId", input.span.spanId],
    ["timestamp", formatTimestamp(input.endTime)],
    ["traceId", input.span.traceId],
  ]);

export class RecordingSpan extends Tracer.NativeSpan {
  readonly #budget = makeSanitizationBudget();
  readonly #onEnd: (record: ReadonlyMap<string, unknown>) => void;
  readonly #component: string;
  #droppedAttributes = 0;
  #droppedEvents = 0;
  #droppedLinks = 0;
  readonly #recordedEvents: (readonly [
    name: string,
    startTime: bigint,
    attributes: unknown,
  ])[] = [];

  constructor(
    options: ConstructorParameters<typeof Tracer.NativeSpan>[0],
    component: string,
    onEnd: (record: ReadonlyMap<string, unknown>) => void,
  ) {
    super({ ...options, links: [], name: truncate(options.name) });
    this.#component = component;
    this.#onEnd = onEnd;
    this.#droppedLinks = options.links.length;
  }

  get droppedAttributes(): number {
    return this.#droppedAttributes;
  }

  get droppedEvents(): number {
    return this.#droppedEvents;
  }

  get droppedLinks(): number {
    return this.#droppedLinks;
  }

  get recordedEvents(): readonly (readonly [
    name: string,
    startTime: bigint,
    attributes: unknown,
  ])[] {
    return this.#recordedEvents;
  }

  override attribute(key: string, value: unknown): void {
    if (
      key.length > MAX_STRING_LENGTH ||
      (this.attributes.size >= MAX_OBJECT_ENTRIES && !this.attributes.has(key))
    ) {
      this.#droppedAttributes += 1;
      return;
    }
    const safeKey = sanitizeString(key, this.#budget);
    const normalized = SENSITIVE_KEY.test(key)
      ? {
          ...sanitizeSpanValue("[REDACTED]", this.#budget),
          normalized: true,
        }
      : sanitizeSpanValue(value, this.#budget);
    if (safeKey !== key || normalized.normalized) {
      this.#droppedAttributes += 1;
    }
    super.attribute(safeKey, normalized.value);
  }

  override event(
    name: string,
    startTime: bigint,
    attributes?: Record<string, unknown>,
  ): void {
    if (this.#recordedEvents.length >= MAX_ARRAY_ITEMS) {
      this.#droppedEvents += 1;
      return;
    }
    const safeName = sanitizeString(name, this.#budget);
    const normalizedAttributes =
      attributes === undefined
        ? { normalized: false, value: undefined }
        : sanitizeSpanValue(attributes, this.#budget);
    if (safeName !== name || normalizedAttributes.normalized) {
      this.#droppedEvents += 1;
    }
    this.#recordedEvents.push([
      safeName,
      startTime,
      normalizedAttributes.value,
    ]);
  }

  override addLinks(links: readonly Tracer.SpanLink[]): void {
    this.#droppedLinks += links.length;
  }

  override end(endTime: bigint, exit: Exit.Exit<unknown, unknown>): void {
    super.end(endTime, exit);
    if (this.sampled) {
      this.#onEnd(
        traceRecord({
          component: this.#component,
          endTime,
          exit,
          span: this,
        }),
      );
    }
  }
}
