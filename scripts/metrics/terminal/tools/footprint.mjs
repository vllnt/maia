/**
 * The footprint table (MP0): per scenario, a tool's whole-server total (every
 * process of the tool, servers and clients) beside the cost per pane. The
 * table is a report: it adds no snapshot row and fails nothing, so it covers a tool
 * loaded from outside the repository like the built-in ones.
 */

/** @typedef {import("../../collect/suites/runtime.mjs").Sample} Sample */

const mebibyte = 1024 * 1024;

/** The idle scenarios hold shells at their prompt; the others load the tool. @param {string} scenario */
const loadOf = (scenario) => (scenario.startsWith("idle-") ? "idle" : "loaded");

/** One decimal, or a dash for a value the tool did not produce. @param {number | undefined} value @param {number} [divisor] */
const figure = (value, divisor = 1) =>
  value === undefined || !Number.isFinite(value)
    ? "-"
    : (value / divisor).toFixed(1);

/**
 * One line per scenario: load, whole-server CPU (ms), peak memory (MiB) and
 * disk (MiB), then the same per pane.
 * @param {string} tool @param {ReadonlyArray<Sample>} samples
 * @returns {ReadonlyArray<string>}
 */
export const footprintLines = (tool, samples) => {
  /** @type {Map<string, Map<string, number>>} */
  const byScenario = new Map();
  samples.forEach((sample) => {
    const { metric, subject } = sample;
    if (subject === undefined || !("value" in sample)) return;
    const { value } = sample;
    const scenario = subject.slice(subject.lastIndexOf("/") + 1);
    /** @type {Map<string, number>} */
    const values = byScenario.get(scenario) ?? new Map();
    values.set(metric, value);
    byScenario.set(scenario, values);
  });
  return [...byScenario]
    .filter(([, values]) => values.has("terminal.cpu.ms"))
    .map(([scenario, values]) => {
      const total = ["cpu.ms", "memory.bytes", "disk.bytes"].map((name) =>
        values.get(`terminal.${name}`),
      );
      const pane = ["cpu.ms", "memory.bytes", "disk.bytes"].map((name) =>
        values.get(`terminal.pane.${name}`),
      );
      const [cpu, memory, disk] = total;
      const [paneCpu, paneMemory, paneDisk] = pane;
      return [
        `${tool} ${scenario} (${loadOf(scenario)})`,
        `total ${figure(cpu)} ms, ${figure(memory, mebibyte)} MiB, ${figure(disk, mebibyte)} MiB written`,
        `per pane ${figure(paneCpu)} ms, ${figure(paneMemory, mebibyte)} MiB, ${figure(paneDisk, mebibyte)} MiB written`,
      ].join("; ");
    });
};
