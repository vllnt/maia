import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import {
  processIo,
  runMaiaBootstrap,
  runProcessMain,
} from "../bootstrap/index.js";
import { decodeJsonText } from "../command-line/index.js";

const packageDirectory = dirname(fileURLToPath(import.meta.url));

const invalidManifest = () =>
  new TypeError("The CLI package manifest is invalid.");
const invalidVersion = () =>
  new TypeError("The CLI package version is invalid.");

const manifestVersion = (manifest: unknown) => {
  if (typeof manifest !== "object" || manifest === null)
    return Effect.fail(invalidManifest());
  return "version" in manifest &&
    typeof manifest.version === "string" &&
    manifest.version.length > 0
    ? Effect.succeed(manifest.version)
    : Effect.fail(invalidVersion());
};

/** The checkout's package version, read through the FileSystem service. */
const readPackageVersion = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const text = yield* fileSystem.readFileString(
    join(packageDirectory, "../../package.json"),
  );
  return yield* manifestVersion(yield* decodeJsonText(text, invalidManifest));
}).pipe(Effect.provide(NodeFileSystem.layer));

const reportStartFailure = (error: unknown) =>
  Effect.sync(() => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    return 1;
  });

/** This checkout's CLI: the bootstrap with the source package's version. */
export const runDevelopmentCli = (
  arguments_: readonly string[] = process.argv.slice(2),
): Effect.Effect<number> =>
  readPackageVersion.pipe(
    Effect.flatMap((version) =>
      runMaiaBootstrap(
        {
          arguments_,
          currentNodeVersion: process.versions.node,
          expectedNodeVersion: "24.19.0",
          io: processIo(),
          version,
        },
        {
          loadAgent: () => import("@maiaos/agent"),
          loadProductCli: () => import("../index.js"),
        },
      ),
    ),
    Effect.catch(reportStartFailure),
  );

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  runProcessMain(runDevelopmentCli());
}
