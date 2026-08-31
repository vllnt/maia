import process from "node:process";

import { MAIA_CONFIG_SCHEMA_ID } from "@maiaos/protocol";
import { Effect, Predicate } from "effect";

import { writeUserConfiguration } from "./writer.js";

const [canonicalUserRoot, expectedDigest, model] = process.argv.slice(2);
if (
  canonicalUserRoot === undefined ||
  expectedDigest === undefined ||
  model === undefined ||
  model.length > 64 ||
  !/^[A-Za-z0-9._-]+$/u.test(model)
) {
  throw new TypeError("Invalid config-writer child arguments.");
}

const contents = `${JSON.stringify(
  {
    $schema: MAIA_CONFIG_SCHEMA_ID,
    runtimes: { codex: { model } },
  },
  undefined,
  2,
)}\n`;

try {
  const receipt = await Effect.runPromise(
    writeUserConfiguration({
      canonicalUserRoot,
      contents,
      destination: { kind: "base" },
      expectedDigest,
    }),
  );
  process.stdout.write(`${JSON.stringify({ digest: receipt.digest })}\n`);
} catch (error) {
  const code =
    Predicate.isObject(error) && Predicate.isString(error.code)
      ? error.code.slice(0, 64)
      : "unknown";
  process.stdout.write(`${JSON.stringify({ code })}\n`);
}
