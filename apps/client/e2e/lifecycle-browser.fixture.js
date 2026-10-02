// Emulates the Desktop host's Node lifecycle commands for the exported
// client. Installed before any bridge fixture, it wraps whichever
// `__TAURI_INTERNALS__` a fixture sets and answers `node_lifecycle_*` from a
// script; every other command reaches the fixture. Never part of the product.
/** @typedef {{ instanceId?: string, reason?: string, state: string }} LifecycleRecord */
/** @typedef {{ start: LifecycleRecord[], status: LifecycleRecord[] }} LifecycleScript */
(() => {
  // The first installed script wins; a later default never replaces it.
  if (Reflect.has(globalThis, "__LIFECYCLE__")) return;
  /** @type {LifecycleRecord} */
  const ready = {
    instanceId: "instance_lifecycle",
    state: "ready",
  };
  const script = /** @type {LifecycleScript | undefined} */ (
    Reflect.get(globalThis, "__LIFECYCLE_SCRIPT__")
  ) ?? { start: [ready], status: [ready] };
  const queues = { start: [...script.start], status: [...script.status] };
  /** @type {{ calls: string[] }} */
  const lifecycle = { calls: [] };
  Reflect.set(globalThis, "__LIFECYCLE__", lifecycle);
  /** @param {"start" | "status"} name */
  const next = (name) => {
    lifecycle.calls.push(name);
    const queue = queues[name];
    const record = queue.length > 1 ? queue.shift() : queue[0];
    return {
      owner: "external",
      pid: 7,
      profile: "default",
      ...(record ?? ready),
    };
  };
  /** @type {unknown} */
  let bridge;
  Object.defineProperty(globalThis, "__TAURI_INTERNALS__", {
    configurable: true,
    get: () => bridge,
    /** @param {{ invoke: (command: string, parameters?: unknown) => Promise<unknown> }} installed */
    set: (installed) => {
      bridge = {
        ...installed,
        /** @param {string} command @param {unknown} parameters */
        invoke: (command, parameters) => {
          if (command === "node_lifecycle_status")
            return Promise.resolve(next("status"));
          if (command === "node_lifecycle_start")
            return Promise.resolve(next("start"));
          return installed.invoke(command, parameters);
        },
      };
    },
  });
})();
