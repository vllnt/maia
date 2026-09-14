const noopSpan = {
  addEvent() {},
  end() {},
  isRecording() {
    return false;
  },
  recordException() {},
  setAttribute() {},
  setAttributes() {},
  setStatus() {},
  updateName() {},
};
const noopTracer = {
  startSpan() {
    return noopSpan;
  },
};
const noopTracerProvider = {
  getTracer() {
    return noopTracer;
  },
};

export const context = {
  active() {
    return undefined;
  },
  with(_context, operation) {
    return operation();
  },
};
export const propagation = {
  getBaggage() {
    return undefined;
  },
  inject() {},
};
export const trace = {
  getSpan() {
    return undefined;
  },
  getTracerProvider() {
    return noopTracerProvider;
  },
  setSpan(activeContext) {
    return activeContext;
  },
};
export const SpanStatusCode = Object.freeze({ ERROR: 2, OK: 1, UNSET: 0 });
