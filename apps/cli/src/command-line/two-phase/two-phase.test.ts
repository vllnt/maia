import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import * as Effect from "effect/Effect";
import { constVoid } from "effect/Function";
import ts from "typescript";

import type { CliIo, OutputContext } from "../emit/index.js";
import { CliArgumentError } from "../input/index.js";

import {
  confirmationOf,
  readInputMode,
  readPipedPreview,
  readTwoPhaseMode,
  runTwoPhase,
  type TwoPhaseMode,
} from "./two-phase.js";

const contextOf = (io: Partial<CliIo>, json = false): OutputContext => ({
  io: { stderr: constVoid, stdout: constVoid, ...io },
  json,
});

const person = (answer: string, asked: string[] = []): Partial<CliIo> => ({
  interactive: true,
  prompt: (question) =>
    Effect.sync(() => {
      asked.push(question);
      return answer;
    }),
});

void test("a confirmation flag chooses the mode; without one only a person at a terminal is asked", () => {
  const nobody = contextOf({});
  assert.equal(readTwoPhaseMode(new Set(["--dry-run"]), nobody), "dry-run");
  assert.equal(
    readTwoPhaseMode(new Set(["--confirm-stdin"]), nobody),
    "confirm-stdin",
  );
  assert.equal(readTwoPhaseMode(new Set(["--yes"]), nobody), "yes");
  assert.equal(readTwoPhaseMode(new Set(), contextOf(person("y"))), "prompt");
  assert.throws(
    () => readTwoPhaseMode(new Set(), nobody),
    /No person can confirm here: preview with '--dry-run', then pipe that preview to '--confirm-stdin', or confirm at once with '--yes'\./u,
  );
  assert.throws(
    () => readTwoPhaseMode(new Set(), contextOf(person("y"), true)),
    /No person can confirm here.*'--dry-run'.*'--confirm-stdin'.*'--yes'/u,
  );
  [
    ["--dry-run", "--confirm-stdin"],
    ["--dry-run", "--yes"],
    ["--confirm-stdin", "--yes"],
  ].forEach((flags) => {
    assert.throws(
      () => readTwoPhaseMode(new Set(flags), nobody),
      /Use one of '--confirm-stdin', '--dry-run', '--yes'\./u,
    );
  });
});

void test("an input-stdin leaf previews with --dry-run, confirms with --confirm-stdin and does both with --yes", () => {
  assert.equal(readInputMode(["--input-stdin", "--dry-run"]), "dry-run");
  assert.equal(readInputMode(["--input-stdin", "--yes"]), "yes");
  assert.equal(readInputMode(["--confirm-stdin"]), "confirm-stdin");
  [
    [],
    ["--yes"],
    ["--dry-run"],
    ["--input-stdin"],
    ["--input-stdin", "--confirm-stdin"],
    ["--input-stdin", "--dry-run", "--yes"],
  ].forEach((tokens) => {
    assert.throws(() => readInputMode(tokens), CliArgumentError);
  });
  assert.throws(
    () => readInputMode(["--input-stdin"]),
    /'--input-stdin --dry-run'.*'--confirm-stdin'.*'--input-stdin --yes'/u,
  );
});

void test("a piped preview is the dry-run envelope, its result, or the preview alone", async () => {
  const preview = { inputDigest: "sha256:x", method: "hold.place.preview" };
  const piped = [
    { ok: true, result: { command: "hold.place.preview", result: preview } },
    { command: "hold.place.preview", result: preview },
    preview,
  ];
  const read = await Promise.all(
    piped.map((value) =>
      Effect.runPromise(
        readPipedPreview(
          contextOf({ stdin: () => Effect.succeed(JSON.stringify(value)) }),
        ),
      ),
    ),
  );
  assert.deepEqual(read, [preview, preview, preview]);
  await assert.rejects(
    Effect.runPromise(
      readPipedPreview(contextOf({ stdin: () => Effect.succeed("[1") })),
    ),
    /The piped preview is invalid/u,
  );
  assert.deepEqual(
    confirmationOf(
      {
        actorId: "a",
        commandId: "c",
        expiresAt: "t",
        holdId: "h",
        issuedAt: "t",
        method: "m",
        proof: "p",
      },
      ["holdId"],
    ),
    { commandId: "c", proof: "p" },
  );
});

/** Runs a two-phase leaf in `mode`, where a person at the terminal answers `answer`. */
const confirmAtTerminal = (answer: string, mode: TwoPhaseMode = "prompt") => {
  const asked: string[] = [];
  const errors: string[] = [];
  const confirmed: object[] = [];
  const written: string[] = [];
  const previewed: string[] = [];
  const program = runTwoPhase({
    confirm: (preview) =>
      Effect.sync(() => {
        confirmed.push(preview);
        return { ok: true as const, value: "done" };
      }),
    context: contextOf({
      ...person(answer, asked),
      stderr: (text) => errors.push(text),
    }),
    mode,
    preview: () =>
      Effect.sync(() => {
        previewed.push("preview");
        return { ok: true as const, value: { proof: "p" } };
      }),
    prompt: {
      describe: () => "Place a hold on project_01.\n",
      question: "Place this hold?",
    },
    writeConfirm: (result) => {
      written.push(result.ok ? result.value : "");
      return 0;
    },
    writePreview: () => 0,
  });
  return Effect.runPromise(program).then((code) => ({
    asked,
    code,
    confirmed,
    errors,
    previewed,
    written,
  }));
};

void test("--yes previews, then confirms with that preview and asks nobody; --dry-run confirms nothing", async () => {
  const yes = await confirmAtTerminal("no", "yes");
  assert.deepEqual(
    [yes.code, yes.previewed, yes.asked, yes.confirmed, yes.written],
    [0, ["preview"], [], [{ proof: "p" }], ["done"]],
  );
  const dry = await confirmAtTerminal("yes", "dry-run");
  assert.deepEqual(
    [dry.code, dry.previewed, dry.asked, dry.confirmed],
    [0, ["preview"], [], []],
  );
});

void test("a person confirms what they read; no confirms nothing", async () => {
  const yes = await confirmAtTerminal("yes");
  assert.deepEqual(
    [yes.code, yes.asked, yes.confirmed, yes.written],
    [0, ["Place this hold? [y/N] "], [{ proof: "p" }], ["done"]],
  );
  assert.equal(yes.errors[0], "Place a hold on project_01.\n");
  const no = await confirmAtTerminal("");
  assert.deepEqual([no.code, no.confirmed], [1, []]);
  assert.match(no.errors.join(""), /Cancelled; nothing changed\./u);
});

/**
 * Every field a confirm-stdin or `--yes` run drops from a preview is one its
 * confirmation's strict schema would refuse. The protocol's catalog lock
 * holds each preview's output and each confirmation's input, so a field a
 * preview gains fails here until the CLI drops it, not in a person's confirm.
 */
const CLI_SOURCE = fileURLToPath(new URL("../../../src/", import.meta.url));
const REPOSITORY = fileURLToPath(new URL("../../../../../", import.meta.url));
const CATALOG = join(REPOSITORY, "packages/protocol/catalog");
const PROTOCOL_SOURCE = join(REPOSITORY, "packages/protocol/src");

/** Fields `confirmationOf` drops from every preview. */
const ALWAYS_DROPPED = new Set(["actorId", "expiresAt", "issuedAt", "method"]);

/**
 * Sites that confirm a preview the CLI reshapes first, and generic runners:
 * this test reads each runner's schema and list from its spec objects.
 */
const NOT_A_RAW_PREVIEW = new Set([
  "command-line/two-phase/two-phase.ts spec.confirmSchema",
  "connection/access/commands.ts spec.confirmSchema",
  "remote-node/commands.ts remoteNodeInstallConfirmParametersSchema",
  "remote-node/commands.ts remoteNodeRegisterConfirmParametersSchema",
  "remote-node/commands.ts remoteNodeRemoveConfirmParametersSchema",
  "routine/commands.ts change.schema",
  "routine/commands.ts schema",
]);

/** A catalog node: a schema, or a reference the catalog shares between schemas, even for a field list. */
type JsonSchema = {
  readonly $ref?: string;
  readonly anyOf?: readonly JsonSchema[];
  readonly oneOf?: readonly JsonSchema[];
  readonly properties?: JsonSchema | Readonly<Record<string, unknown>>;
  readonly required?: JsonSchema | readonly string[];
};

type CatalogLock = {
  readonly operations: readonly {
    readonly id: string;
    readonly input: string;
    readonly output: string;
  }[];
  readonly schemas: Readonly<Record<string, JsonSchema>>;
};

/** A preview's fields its confirmation refuses, and the fields that confirmation takes. */
type Pair = {
  readonly shown: ReadonlySet<string>;
  readonly taken: ReadonlySet<string>;
};

const filesUnder = (directory: string): readonly string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return filesUnder(path);
    return path.endsWith(".ts") && !path.endsWith(".test.ts") ? [path] : [];
  });

const camel = (id: string): string =>
  id.replaceAll(/[.\-_]([a-z])/gu, (_, letter: string) => letter.toUpperCase());

/**
 * Each preview whose `.confirm` the catalog holds, by its confirmation's
 * operation ID. A union member counts when it holds every field the
 * confirmation requires: a blocked plan with no proof never confirms.
 */
const catalogPairs = (): ReadonlyMap<string, Pair> =>
  new Map(
    readdirSync(CATALOG)
      .filter((name) => name.endsWith(".lock.json"))
      .flatMap((name) => {
        const lock = JSON.parse(
          readFileSync(join(CATALOG, name), "utf8"),
        ) as CatalogLock;
        const resolve = (schema: JsonSchema): JsonSchema =>
          schema.$ref === undefined
            ? schema
            : resolve(lock.schemas[schema.$ref.split("/").at(-1) ?? ""] ?? {});
        /** A schema's field names, through a shared field list. */
        const fieldsOf = (schema: JsonSchema): readonly string[] => {
          const properties: object = resolve(
            new Object(schema.properties ?? {}),
          );
          return Object.keys(properties);
        };
        const requiredOf = (schema: JsonSchema): readonly string[] => {
          const required: unknown = Array.isArray(schema.required)
            ? schema.required
            : resolve(new Object(schema.required ?? {}));
          return Array.isArray(required)
            ? required.filter((key): key is string => typeof key === "string")
            : [];
        };
        const byDigest = (digest: string) =>
          resolve(
            lock.schemas[digest] ?? lock.schemas[digest.slice(7, 19)] ?? {},
          );
        const operations = new Map(lock.operations.map((op) => [op.id, op]));
        return lock.operations.flatMap((preview) => {
          const confirm = operations.get(
            preview.id.replace(/\.preview$/u, ".confirm"),
          );
          if (!preview.id.endsWith(".preview") || confirm === undefined)
            return [];
          const input = byDigest(confirm.input);
          const taken = new Set(fieldsOf(input));
          const output = byDigest(preview.output);
          const confirmable = (output.anyOf ?? output.oneOf ?? [output])
            .map(resolve)
            .filter((member) =>
              requiredOf(input).every((key) => fieldsOf(member).includes(key)),
            );
          const shown = new Set(
            confirmable.flatMap((member) =>
              fieldsOf(member).filter(
                (key) => !ALWAYS_DROPPED.has(key) && !taken.has(key),
              ),
            ),
          );
          return [[confirm.id, { shown, taken }] as const];
        });
      }),
  );

/** The confirmation each protocol parameters schema belongs to, by its runtime schema's name. */
const protocolConfirmations = (): ReadonlyMap<string, string> =>
  new Map(
    filesUnder(PROTOCOL_SOURCE).flatMap((path) => {
      const found: (readonly [string, string])[] = [];
      const visit = (node: ts.Node): void => {
        if (ts.isObjectLiteralExpression(node)) {
          const props = new Map(
            node.properties
              .filter(ts.isPropertyAssignment)
              .map((property) => [
                property.name.getText(),
                property.initializer,
              ]),
          );
          const method = props.get("method");
          const parameters = props.get("parameters");
          const literal =
            method !== undefined && ts.isCallExpression(method)
              ? method.arguments[0]
              : undefined;
          if (
            literal !== undefined &&
            ts.isStringLiteral(literal) &&
            literal.text.endsWith(".confirm") &&
            parameters !== undefined &&
            ts.isIdentifier(parameters)
          )
            found.push([
              parameters.text.replace(/EffectSchema$/u, "Schema"),
              literal.text,
            ]);
        }
        ts.forEachChild(node, visit);
      };
      visit(
        ts.createSourceFile(
          path,
          readFileSync(path, "utf8"),
          ts.ScriptTarget.Latest,
          true,
        ),
      );
      return found;
    }),
  );

/** One place the CLI drops a preview's fields before it confirms. */
type Site = {
  readonly at: string;
  /** Absent where the CLI reshapes the preview first, or the list is no literal. */
  readonly dropped?: readonly string[];
  readonly schema: string;
};

const unwrap = (node: ts.Expression): ts.Expression =>
  ts.isAsExpression(node) ||
  ts.isSatisfiesExpression(node) ||
  ts.isParenthesizedExpression(node)
    ? unwrap(node.expression)
    : node;

/** Every `confirmParameters` call and every spec object naming a confirmation schema, in each CLI source file. */
const cliSites = (): readonly Site[] =>
  filesUnder(CLI_SOURCE).flatMap((path) => {
    const source = ts.createSourceFile(
      path,
      readFileSync(path, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    const file = relative(CLI_SOURCE, path);
    const constants = new Map<string, ts.Expression>();
    const collect = (node: ts.Node): void => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer !== undefined
      )
        constants.set(node.name.text, unwrap(node.initializer));
      ts.forEachChild(node, collect);
    };
    collect(source);
    const resolved = (node: ts.Expression): ts.Expression => {
      const bare = unwrap(node);
      return ts.isIdentifier(bare) && constants.has(bare.text)
        ? resolved(constants.get(bare.text) ?? bare)
        : bare;
    };
    const listOf = (node: ts.Expression | undefined) => {
      if (node === undefined) return [];
      const list = resolved(node);
      if (!ts.isArrayLiteralExpression(list)) return;
      const keys = list.elements.flatMap((element) =>
        ts.isStringLiteral(element) ? [element.text] : [],
      );
      return keys.length === list.elements.length ? keys : undefined;
    };
    /** A spec object's own properties, after those of the objects it spreads. */
    const propertiesOf = (
      node: ts.ObjectLiteralExpression,
    ): ReadonlyMap<string, ts.Expression> =>
      new Map(
        node.properties.flatMap((property) => {
          if (ts.isPropertyAssignment(property))
            return [[property.name.getText(), property.initializer] as const];
          if (ts.isSpreadAssignment(property)) {
            const spread = resolved(property.expression);
            return ts.isObjectLiteralExpression(spread)
              ? [...propertiesOf(spread)]
              : [];
          }
          return [];
        }),
      );
    /** The list a generic runner in this file passes for the spec objects it confirms, which then name none. */
    const runnerDrops = (node: ts.Node): readonly string[] | undefined => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "confirmParameters" &&
        node.arguments[0] !== undefined &&
        ts.isPropertyAccessExpression(node.arguments[0])
      )
        return listOf(node.arguments[2]);
      return ts.forEachChild(node, runnerDrops);
    };
    const runnerList = runnerDrops(source) ?? [];
    const sites: Site[] = [];
    const add = (
      node: ts.Node,
      schema: ts.Expression | undefined,
      dropped: readonly string[] | undefined,
    ) => {
      if (schema === undefined) return;
      sites.push({
        at: `${file}:${String(source.getLineAndCharacterOfPosition(node.getStart()).line + 1)}`,
        ...(dropped === undefined ? {} : { dropped }),
        schema: `${file} ${schema.getText()}`,
      });
    };
    const visit = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "confirmParameters"
      ) {
        const [schema, preview, dropped] = node.arguments;
        add(
          node,
          schema,
          preview === undefined || ts.isCallExpression(preview)
            ? undefined
            : listOf(dropped),
        );
      }
      if (ts.isObjectLiteralExpression(node)) {
        const props = propertiesOf(node);
        const schema = props.get("confirmSchema") ?? props.get("schema");
        if (
          schema !== undefined &&
          ts.isIdentifier(schema) &&
          (props.has("confirmSchema") || props.has("previewOnly"))
        )
          add(
            node,
            schema,
            props.has("previewOnly")
              ? listOf(props.get("previewOnly"))
              : runnerList,
          );
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return sites;
  });

void test("every preview field a confirmation refuses is one the CLI drops before it confirms", () => {
  const pairs = catalogPairs();
  const confirmations = protocolConfirmations();
  const confirmationOf = (schema: string): string | undefined => {
    const name = schema.split(" ").at(-1) ?? "";
    return (
      confirmations.get(name) ??
      [...pairs.keys()].find(
        (id) =>
          `${camel(id.replace(/\.confirm$/u, ""))}ConfirmParametersSchema` ===
          name,
      )
    );
  };
  const sites = cliSites();
  const skipped = new Set<string>();
  const problems = sites.flatMap(({ at, dropped, schema }) => {
    const pair = pairs.get(confirmationOf(schema) ?? "");
    if (dropped === undefined || pair === undefined) {
      skipped.add(schema);
      return [];
    }
    const kept = [...pair.shown].filter((key) => !dropped.includes(key));
    const lost = dropped.filter((key) => pair.taken.has(key));
    return [
      ...kept.map(
        (key) => `${at}: the preview's "${key}" reaches the confirmation`,
      ),
      ...lost.map(
        (key) => `${at}: "${key}" is dropped, but the confirmation takes it`,
      ),
    ];
  });
  assert.deepEqual(problems, []);
  assert.deepEqual([...skipped].sort(), [...NOT_A_RAW_PREVIEW].sort());
  assert.ok(sites.length > 40, `found ${String(sites.length)} sites`);
});
