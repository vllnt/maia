import { writeFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";

import { runChecked } from "../../../scripts/lib/process.mjs";

/**
 * Writes `migration.schema.json`, the JSON Schema of the `maia.migration/v1`
 * format, from the decoder in `src/migrate/format/format.ts`. It compiles the
 * test project, asks the compiled decoder for its JSON Schema, and formats the
 * file. `src/migrate/format/format.test.ts` fails while the committed file and the
 * decoder differ.
 */

const packageDirectory = fileURLToPath(new URL("../", import.meta.url));
const target = fileURLToPath(
  new URL("../migration.schema.json", import.meta.url),
);

/** @param {ReadonlyArray<string>} commandArguments */
const run = (commandArguments) =>
  runChecked({
    arguments: [...commandArguments],
    command: "pnpm",
    cwd: packageDirectory,
  });

run(["exec", "tsc", "--project", "tsconfig.test.json"]);

/** @type {unknown} */
const format = await import(
  new URL("../.test-dist/migrate/format/format.js", import.meta.url).href
);
/** @type {unknown} */
const generate =
  typeof format === "object" && format !== null
    ? Reflect.get(format, "migrationJsonSchema")
    : undefined;
if (typeof generate !== "function")
  throw new TypeError("The compiled format exports no migrationJsonSchema.");

/** @type {unknown} */
const schema = Reflect.apply(generate, undefined, []);
writeFileSync(target, `${JSON.stringify(schema, undefined, 2)}\n`);
run(["exec", "prettier", "--write", target]);
