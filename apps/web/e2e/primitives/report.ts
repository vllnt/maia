import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

import type {
  FullConfig,
  Reporter,
  Suite,
  TestCase,
  TestResult,
} from "@playwright/test/reporter";

/** One primitive's journey: whether every test of its spec passed, and how long they ran. */
type Row = {
  readonly durationMs: number;
  readonly primitive: string;
  readonly result: "fail" | "pass";
};

const primitiveOf = (test: TestCase): string =>
  basename(test.location.file, ".spec.ts");

/**
 * Writes the primitives report, one screen of JSON: a row per primitive
 * (its spec file), pass or fail and its duration. A primitive whose test
 * never ran reads fail. `outputFile` is relative to the config's folder.
 */
export default class PrimitivesReport implements Reporter {
  #folder = process.cwd();
  readonly #outputFile: string;
  readonly #ran = new Set<string>();
  #rows = new Map<string, Row>();

  constructor({ outputFile }: { readonly outputFile: string }) {
    this.#outputFile = outputFile;
  }

  onBegin(config: FullConfig, suite: Suite): void {
    if (config.configFile !== undefined)
      this.#folder = dirname(config.configFile);
    this.#rows = new Map(
      suite
        .allTests()
        .map((test) => [
          primitiveOf(test),
          { durationMs: 0, primitive: primitiveOf(test), result: "fail" },
        ]),
    );
  }

  onEnd(): void {
    const rows = [...this.#rows.values()].toSorted((left, right) =>
      left.primitive.localeCompare(right.primitive),
    );
    const ok = rows.every(({ result }) => result === "pass");
    const lines = rows.map((row) => JSON.stringify(row)).join(",\n  ");
    const report = `{\n "ok": ${String(ok)},\n "rows": [\n  ${lines}\n ]\n}\n`;
    const file = resolve(this.#folder, this.#outputFile);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, report);
    process.stdout.write(report);
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const primitive = primitiveOf(test);
    const passed = result.status === test.expectedStatus;
    const before = this.#ran.has(primitive)
      ? this.#rows.get(primitive)
      : undefined;
    this.#ran.add(primitive);
    this.#rows.set(primitive, {
      durationMs: (before?.durationMs ?? 0) + result.duration,
      primitive,
      result: passed && (before?.result ?? "pass") === "pass" ? "pass" : "fail",
    });
  }
}
