import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type { SessionAdoptPreviewParameters } from "@maiaos/sdk";
import { sessionAdoptPreviewParametersSchema } from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import { CliArgumentError } from "../command-line/input/index.js";

/** Most sessions one import adopts; its preview artifact stays under the 64 KiB stdin bound. */
export const MAX_IMPORT_ENTRIES = 64;
/** The CLI's stdin reader cuts a pipe at 65,536 bytes; a manifest file and a preview artifact each stay within it. */
export const MAX_IMPORT_BYTES = 64 * 1024;

const ENTRY_KEYS = new Set([
  "attestEnded",
  "harness",
  "hostAuthority",
  "labels",
  "nativeId",
  "role",
  "title",
  "workspaceId",
]);

type Harness = "claude-code" | "codex-cli";

/** One manifest entry: the adoption to preview, with a refusal when this Node cannot adopt it. */
export type ManifestEntry = {
  readonly harness: Harness;
  readonly index: number;
  readonly nativeId: string;
  /** Set when the entry asks for something this Node cannot adopt. */
  readonly refusal?: string;
  readonly request: Omit<SessionAdoptPreviewParameters, "commandId">;
};

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const invalid = (message: string) => new CliArgumentError(message);

const unreadable = () =>
  invalid("Option '--from' must name a readable JSON file.");

/** Reads the manifest file: a bounded, UTF-8 JSON text. */
export const readManifestFile = (
  path: string,
): Effect.Effect<string, CliArgumentError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fs.stat(path);
    if (info.type !== "File") return yield* unreadable();
    if (Number(info.size) > MAX_IMPORT_BYTES)
      return yield* invalid(
        `The import file must be at most ${String(MAX_IMPORT_BYTES)} bytes.`,
      );
    const bytes = yield* fs.readFile(path);
    return yield* Effect.try({
      catch: () => invalid("The import file must be UTF-8 text."),
      try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    });
  }).pipe(
    Effect.catchTag("PlatformError", () => Effect.fail(unreadable())),
    Effect.provide(NodeFileSystem.layer),
  );

const hostFields = (value: unknown, where: string) => {
  if (value === undefined) return {};
  if (
    !isRecord(value) ||
    Object.keys(value).some((key) => key !== "permission")
  )
    throw invalid(
      `${where}: 'hostAuthority' must be an object with an optional 'permission'.`,
    );
  const { permission } = value;
  return {
    hostAuthority: true as const,
    ...(permission === undefined ? {} : { permission }),
  };
};

/** Title, labels and role arrive with the Session model; until then an entry that sets one gets a refusal. */
const unsupportedFields = (entry: Json): string | undefined => {
  const named = ["title", "labels", "role"].filter(
    (key) => entry[key] !== undefined,
  );
  return named.length === 0
    ? undefined
    : `This Node cannot yet adopt with ${named.join(", ")}.`;
};

const readHarness = (value: Json, where: string): Harness => {
  const unknown = Object.keys(value).filter((key) => !ENTRY_KEYS.has(key));
  if (unknown.length > 0)
    throw invalid(`${where} has unknown fields: ${unknown.join(", ")}.`);
  const { harness } = value;
  if (harness !== "claude-code" && harness !== "codex-cli")
    throw invalid(`${where}: 'harness' must be claude-code or codex-cli.`);
  return harness;
};

const parseEntry = (value: unknown, index: number): ManifestEntry => {
  const where = `Entry ${String(index)}`;
  if (!isRecord(value)) throw invalid(`${where} must be an object.`);
  const harness = readHarness(value, where);
  const { attestEnded, hostAuthority, nativeId, workspaceId } = value;
  const parsed = sessionAdoptPreviewParametersSchema.safeParse({
    ...(attestEnded === undefined ? {} : { attestEnded }),
    commandId: "command_manifest_check",
    executor: harness,
    ...hostFields(hostAuthority, where),
    nativeId,
    workspaceId,
  });
  if (!parsed.success)
    throw invalid(
      `${where}: 'nativeId', 'workspaceId', 'attestEnded' or 'hostAuthority' is invalid.`,
    );
  const { commandId: _commandId, ...request } = parsed.data;
  const refusal = unsupportedFields(value);
  return {
    harness,
    index,
    nativeId: request.nativeId,
    ...(refusal === undefined ? {} : { refusal }),
    request,
  };
};

const requireEntries = (document: unknown): readonly unknown[] => {
  const entries = isRecord(document) ? document.entries : undefined;
  if (!Array.isArray(entries) || entries.length === 0)
    throw invalid(
      'The import file must be { "entries": [ ... ] } with at least one entry.',
    );
  if (entries.length > MAX_IMPORT_ENTRIES)
    throw invalid(
      `An import takes at most ${String(MAX_IMPORT_ENTRIES)} entries; split the file.`,
    );
  return entries as readonly unknown[];
};

const requireDistinct = (entries: readonly ManifestEntry[]): void => {
  const seen = new Set<string>();
  entries.forEach((entry) => {
    const key = `${entry.harness}:${entry.nativeId}`;
    if (seen.has(key))
      throw invalid(`Entry ${String(entry.index)} repeats ${key}.`);
    seen.add(key);
  });
};

const decodeDocument = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown),
);

/** A manifest `{ "entries": [...] }`, checked whole before any preview runs. */
export const parseManifest = (
  text: string,
): Effect.Effect<readonly ManifestEntry[], CliArgumentError> =>
  decodeDocument(text).pipe(
    Effect.mapError(() => invalid("The import file is not valid JSON.")),
    Effect.flatMap((document) =>
      Effect.try({
        catch: (error) =>
          error instanceof CliArgumentError
            ? error
            : invalid("The import file is invalid."),
        try: () => {
          const parsed = requireEntries(document).map(parseEntry);
          requireDistinct(parsed);
          return parsed;
        },
      }),
    ),
  );
