// Stands in for @opentelemetry/api in the managed worker bundle. The worker
// records no telemetry, so every call does nothing; the export and key names
// copy that package's API.

const ignore = () => {
  // The worker records no telemetry.
};
const noopSpan = {
  addEvent: ignore,
  end: ignore,
  isRecording: () => false,
  recordException: ignore,
  setAttribute: ignore,
  setAttributes: ignore,
  setStatus: ignore,
  updateName: ignore,
};
const noopTracer = { startSpan: () => noopSpan };
const noopTracerProvider = { getTracer: () => noopTracer };

export const context = {
  active: ignore,
  /**
   * @template T
   * @param {unknown} _context
   * @param {() => T} operation
   * @returns {T}
   */
  with: (_context, operation) => operation(),
};
export const propagation = { getBaggage: ignore, inject: ignore };
export const trace = {
  getSpan: ignore,
  getTracerProvider: () => noopTracerProvider,
  /**
   * @template T
   * @param {T} activeContext
   * @returns {T}
   */
  setSpan: (activeContext) => activeContext,
};
const spanStatusCode = Object.freeze(
  Object.fromEntries([
    ["ERROR", 2],
    ["OK", 1],
    ["UNSET", 0],
  ]),
);
export { spanStatusCode as SpanStatusCode };
