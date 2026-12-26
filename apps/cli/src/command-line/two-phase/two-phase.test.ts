import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import * as Effect from "effect/Effect";
import { constVoid } from "effect/Function";
import ts from "typescript";

import type { CliIo, OutputContext } from "../emit/index.js";
import { CliArgumentError } from "../input/index.js";

import { readInputMode } from "./input-two-phase.js";
import {
  ALWAYS_DROPPED,
  confirmationOf,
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
 * confirmation's strict schema would refuse, and this test checks every
 * confirmation the CLI exposes. The protocol's catalog lock holds each
 * preview's output and each confirmation's input, so a field a preview gains
 * fails here until the CLI drops it, not in a person's confirm.
 */
const CLI_SOURCE = fileURLToPath(new URL("../../../src/", import.meta.url));
const REPOSITORY = fileURLToPath(new URL("../../../../../", import.meta.url));
const CATALOG = join(REPOSITORY, "packages/protocol/catalog");
const PROTOCOL_SOURCE = join(REPOSITORY, "packages/protocol/src");
/** The folder whose `confirmParameters` and `confirmationOf` drop a preview's fields. */
const STRIP_FOLDER = join(CLI_SOURCE, "command-line");
const STRIP_DEFINITION = join(STRIP_FOLDER, "two-phase/two-phase.ts");
const STRIP_HELPERS = new Set(["confirmationOf", "confirmParameters"]);

/** The confirmations the CLI exposes that no site here checks, and why. */
const UNCHECKED: Readonly<Record<string, string>> = {
  "node.remote.install.confirm": "confirms a plan the CLI builds from it",
  "node.remote.register.confirm": "confirms a plan the CLI builds from it",
  "node.remote.remove.confirm": "confirms a plan the CLI builds from it",
  "secret.set.confirm": "picks each field it sends by name",
  "session.adopt.confirm": "sends the preview's handle and digest alone",
  "skills.sync.confirm": "the SDK's fan-out builds each confirmation",
};

/** Fields a confirmation requires that its preview never shows: the CLI reads them from another input. */
const INPUT_ONLY: Readonly<Record<string, readonly string[]>> = {
  "node.remote.install.confirm": [
    "host",
    "profile",
    "root",
    "keep",
    "nodeRuntime",
  ],
  "node.remote.register.confirm": ["host"],
  "routine.trigger.create.confirm": ["signingSecret"],
  "secret.set.confirm": ["commandId", "secretValue"],
  "skills.sync.confirm": ["change"],
  "voice.managed-turn.confirm": [
    "scopeId",
    "systemPromptSha256",
    "toolCallId",
    "utterance",
    "confirmation",
  ],
};

/**
 * Sites that confirm a preview the CLI reshapes first, and the generic
 * runners, whose spec objects this test reads instead.
 */
const NOT_A_RAW_PREVIEW = new Set([
  "command-line/two-phase/input-two-phase.ts spec.confirmSchema",
  "command-line/two-phase/two-phase.ts schema",
  "connection/access/set.ts spec.confirmSchema",
  "remote-node/commands.ts remoteNodeInstallConfirmParametersSchema",
  "remote-node/commands.ts remoteNodeRegisterConfirmParametersSchema",
  "remote-node/commands.ts remoteNodeRemoveConfirmParametersSchema",
  "routine/commands/previewed.ts change.schema",
  "routine/commands/previewed.ts schema",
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
    readonly surfaces?: readonly string[];
  }[];
  readonly schemas: Readonly<Record<string, JsonSchema>>;
};

/** A preview and its confirmation, as the catalog holds them. */
type Pair = {
  /** The count of the preview's shapes that hold what the confirmation requires. */
  readonly confirmable: number;
  /** Fields the confirmation requires that no shape of the preview shows. */
  readonly inputOnly: readonly string[];
  /** Fields a confirmable preview shows that the confirmation refuses. */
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

/** A file's syntax tree; a file that does not parse fails the test, so no site hides in a broken tree. */
const sourceOf = (path: string): ts.SourceFile => {
  const text = readFileSync(path, "utf8");
  const diagnostics = ts
    .createProgram({
      options: { noLib: true, noResolve: true, types: [] },
      rootNames: [path],
    })
    .getSyntacticDiagnostics();
  assert.deepEqual(
    diagnostics.map((diagnostic) =>
      ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
    ),
    [],
    `${path} does not parse`,
  );
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
};

/**
 * Each preview whose `.confirm` the catalog holds, by its confirmation's
 * operation ID, and the confirmations the CLI exposes. A shape of a preview
 * is confirmable when it holds every field the confirmation requires, but
 * for the ones no shape shows: a blocked plan with no proof never confirms.
 */
const catalog = () => {
  const locks = readdirSync(CATALOG, { encoding: "utf8", recursive: true })
    .filter((name) => name.endsWith(".lock.json"))
    .map(
      (name) =>
        JSON.parse(readFileSync(join(CATALOG, name), "utf8")) as CatalogLock,
    );
  const cli = new Set(
    locks.flatMap((lock) =>
      lock.operations
        .filter(
          ({ id, surfaces }) =>
            id.endsWith(".confirm") && surfaces?.includes("cli") === true,
        )
        .map(({ id }) => id),
    ),
  );
  const pairs = new Map(
    locks.flatMap((lock) => {
      const resolve = (schema: JsonSchema): JsonSchema =>
        schema.$ref === undefined
          ? schema
          : resolve(lock.schemas[schema.$ref.split("/").at(-1) ?? ""] ?? {});
      /** A schema's field names, through a shared field list. */
      const fieldsOf = (schema: JsonSchema): readonly string[] => {
        const properties: object = resolve(new Object(schema.properties ?? {}));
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
        const shapes = (output.anyOf ?? output.oneOf ?? [output]).map(resolve);
        const showable = new Set(shapes.flatMap(fieldsOf));
        const inputOnly = requiredOf(input).filter((key) => !showable.has(key));
        const confirmable = shapes.filter((shape) =>
          requiredOf(input).every(
            (key) => inputOnly.includes(key) || fieldsOf(shape).includes(key),
          ),
        );
        const shown = new Set(
          confirmable.flatMap((shape) =>
            fieldsOf(shape).filter(
              (key) => !ALWAYS_DROPPED.includes(key) && !taken.has(key),
            ),
          ),
        );
        const pair: Pair = {
          confirmable: confirmable.length,
          inputOnly,
          shown,
          taken,
        };
        return [[confirm.id, pair] as const];
      });
    }),
  );
  return { cli, pairs };
};

/**
 * The confirmation each protocol parameters schema belongs to, by its
 * runtime schema's name: from each request, `{ method, parameters }` or
 * `request(method, parameters)`, through every name a file gives it. A
 * schema two confirmations share goes to the one its name spells.
 */
const protocolConfirmations = (): ReadonlyMap<string, string> =>
  new Map(
    filesUnder(PROTOCOL_SOURCE).flatMap((path) => {
      const requests: (readonly [string, string])[] = [];
      const aliases = new Map<string, string>();
      const record = (
        method: ts.Expression | undefined,
        parameters: ts.Expression | undefined,
      ) => {
        if (
          method !== undefined &&
          ts.isStringLiteral(method) &&
          method.text.endsWith(".confirm") &&
          parameters !== undefined &&
          ts.isIdentifier(parameters)
        )
          requests.push([parameters.text, method.text]);
      };
      const visit = (node: ts.Node): void => {
        if (ts.isObjectLiteralExpression(node)) {
          const properties = new Map(
            node.properties
              .filter(ts.isPropertyAssignment)
              .map((property) => [
                property.name.getText(),
                property.initializer,
              ]),
          );
          const method = properties.get("method");
          record(
            method !== undefined && ts.isCallExpression(method)
              ? method.arguments[0]
              : undefined,
            properties.get("parameters"),
          );
        }
        if (ts.isCallExpression(node))
          record(node.arguments[0], node.arguments[1]);
        if (
          ts.isVariableDeclaration(node) &&
          ts.isIdentifier(node.name) &&
          node.initializer !== undefined &&
          ts.isIdentifier(node.initializer)
        )
          aliases.set(node.name.text, node.initializer.text);
        ts.forEachChild(node, visit);
      };
      visit(sourceOf(path));
      const idsOf = (name: string, depth = 0): readonly string[] => {
        const own = requests.filter(([local]) => local === name);
        if (own.length > 0) return own.map(([, id]) => id);
        const copied = aliases.get(name);
        return copied === undefined || depth > 8
          ? []
          : idsOf(copied, depth + 1);
      };
      return [
        ...new Set([...requests.map(([name]) => name), ...aliases.keys()]),
      ].flatMap((name) => {
        const runtime = name.replace(/EffectSchema$/u, "Schema");
        const ids = idsOf(name);
        const id =
          ids.length === 1
            ? ids[0]
            : ids.find(
                (candidate) =>
                  `${camel(candidate.replace(/\.confirm$/u, ""))}ConfirmParametersSchema` ===
                  runtime,
              );
        return id === undefined ? [] : [[runtime, id] as const];
      });
    }),
  );

/** One place the CLI drops a preview's fields before it confirms. */
type Site = {
  readonly at: string;
  /** Absent where the CLI reshapes the preview first, or the list is no literal. */
  readonly dropped?: readonly string[];
  /** Why this test cannot check the site as written. */
  readonly problem?: string;
  readonly schema: string;
};

const unwrap = (node: ts.Expression): ts.Expression =>
  ts.isAsExpression(node) ||
  ts.isSatisfiesExpression(node) ||
  ts.isParenthesizedExpression(node)
    ? unwrap(node.expression)
    : node;

/** The schema whose `parse` or `safeParse` takes what `node` builds, if one does. */
const parsingSchema = (node: ts.Node): ts.Expression | undefined => {
  const parent = node.parent;
  if (ts.isSourceFile(parent)) return;
  if (ts.isCallExpression(parent))
    return ts.isPropertyAccessExpression(parent.expression)
      ? parent.expression.expression
      : undefined;
  return parsingSchema(parent);
};

/**
 * Every call to the strip helpers, under any name a file imports them by,
 * and every spec object naming a confirmation schema, in each CLI source file.
 */
const cliSites = (
  confirmations: ReadonlyMap<string, string>,
): readonly Site[] =>
  filesUnder(CLI_SOURCE).flatMap((path) => {
    const source = sourceOf(path);
    const file = relative(CLI_SOURCE, path);
    const imports = source.statements
      .filter(ts.isImportDeclaration)
      .flatMap((declaration) => {
        const from = declaration.moduleSpecifier;
        const bindings = declaration.importClause?.namedBindings;
        return ts.isStringLiteral(from) &&
          join(dirname(path), from.text).startsWith(`${STRIP_FOLDER}/`) &&
          bindings !== undefined
          ? [bindings]
          : [];
      });
    const helpers = new Map(
      path === STRIP_DEFINITION
        ? [...STRIP_HELPERS].map((name) => [name, name] as const)
        : imports.flatMap((bindings) =>
            ts.isNamedImports(bindings)
              ? bindings.elements.flatMap((element) => {
                  const imported = (element.propertyName ?? element.name).text;
                  return STRIP_HELPERS.has(imported)
                    ? [[element.name.text, imported] as const]
                    : [];
                })
              : [],
          ),
    );
    const namespaces = new Set(
      imports.flatMap((bindings) =>
        ts.isNamespaceImport(bindings) ? [bindings.name.text] : [],
      ),
    );
    const helperOf = (call: ts.CallExpression): string | undefined => {
      const callee = call.expression;
      if (ts.isIdentifier(callee)) return helpers.get(callee.text);
      return ts.isPropertyAccessExpression(callee) &&
        ts.isIdentifier(callee.expression) &&
        namespaces.has(callee.expression.text) &&
        STRIP_HELPERS.has(callee.name.text)
        ? callee.name.text
        : undefined;
    };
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
    /** Where each name the file binds comes from: a parameter, or the property it destructures. */
    const origins = new Map<string, ReadonlySet<string>>();
    const bind = (name: string, origin: string): void => {
      origins.set(name, new Set([...(origins.get(name) ?? []), origin]));
    };
    const collectOrigins = (node: ts.Node): void => {
      if (ts.isParameter(node) && ts.isIdentifier(node.name))
        bind(node.name.text, node.name.text);
      const pattern = node.parent;
      if (
        ts.isBindingElement(node) &&
        ts.isIdentifier(node.name) &&
        ts.isObjectBindingPattern(pattern) &&
        ts.isVariableDeclaration(pattern.parent) &&
        pattern.parent.initializer !== undefined
      )
        bind(
          node.name.text,
          `${unwrap(pattern.parent.initializer).getText()}.${(node.propertyName ?? node.name).getText()}`,
        );
      ts.forEachChild(node, collectOrigins);
    };
    collectOrigins(source);
    /** The path an expression reads: a destructured name reads as its object's property; a name bound twice matches nothing. */
    const pathOf = (node: ts.Expression): string => {
      const bare = resolved(node);
      const from = ts.isIdentifier(bare) ? origins.get(bare.text) : undefined;
      if (from === undefined) return bare.getText();
      return from.size === 1
        ? [...from].join("")
        : `${bare.getText()} (bound ${String(from.size)} ways)`;
    };
    /**
     * The list a runner must drop: its spec's `previewOnly` next to the
     * spec's schema, or the `previewOnly` parameter next to a schema
     * parameter. Absent when the schema is neither.
     */
    const siblingList = (schema: ts.Expression): string | undefined => {
      const path = pathOf(schema);
      const spec = /^(?<owner>.+)\.(?:confirmSchema|schema)$/u.exec(path)
        ?.groups?.owner;
      if (spec !== undefined) return `${spec}.previewOnly`;
      return origins.get(path)?.has(path) === true &&
        origins.get(path)?.size === 1
        ? "previewOnly"
        : undefined;
    };
    /** A literal list's keys; absent for a list that is no literal. */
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
    const at = (node: ts.Node) =>
      `${file}:${String(source.getLineAndCharacterOfPosition(node.getStart()).line + 1)}`;
    /**
     * A strip call: its schema, the preview, then the list it drops. A
     * runner, whose schema is no confirmation's, drops its spec's
     * `previewOnly` and no other list: one would apply to every spec it runs.
     */
    const stripSite = (call: ts.CallExpression, helper: string): Site => {
      const [first, second, third] = call.arguments;
      const [schema, preview, list] =
        helper === "confirmParameters"
          ? [first, second, third]
          : [parsingSchema(call), first, second];
      const named = schema === undefined ? helper : schema.getText();
      if (preview !== undefined && ts.isCallExpression(preview))
        return { at: at(call), schema: `${file} ${named}` };
      const dropped = listOf(list);
      const runner = !confirmations.has(named.split(".").at(-1) ?? named);
      const expected = schema === undefined ? undefined : siblingList(schema);
      const actual = list === undefined ? "no list" : pathOf(list);
      const problem =
        expected === undefined
          ? `"${named}" is no confirmation schema the protocol names, nor a runner's spec schema`
          : `a runner drops ${actual}, not ${expected}`;
      return {
        at: at(call),
        ...(dropped === undefined ? {} : { dropped }),
        ...(runner && actual !== expected ? { problem } : {}),
        schema: `${file} ${named}`,
      };
    };
    const sites: Site[] = [];
    const visit = (node: ts.Node): void => {
      const helper = ts.isCallExpression(node) ? helperOf(node) : undefined;
      if (helper !== undefined && ts.isCallExpression(node))
        sites.push(stripSite(node, helper));
      if (ts.isObjectLiteralExpression(node)) {
        const properties = propertiesOf(node);
        const schema =
          properties.get("confirmSchema") ?? properties.get("schema");
        if (
          schema !== undefined &&
          ts.isIdentifier(schema) &&
          confirmations.has(schema.text)
        ) {
          const dropped = listOf(properties.get("previewOnly"));
          sites.push({
            at: at(node),
            ...(dropped === undefined ? {} : { dropped }),
            schema: `${file} ${schema.text}`,
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return sites;
  });

void test("every preview field a confirmation refuses is one the CLI drops before it confirms", () => {
  const { cli, pairs } = catalog();
  const confirmations = protocolConfirmations();
  const checked = new Set<string>();
  const skipped = new Set<string>();
  const problems = cliSites(confirmations).flatMap(
    ({ at, dropped, problem, schema }) => {
      if (problem !== undefined) return [`${at}: ${problem}`];
      const id = confirmations.get(schema.split(" ").at(-1) ?? "");
      const pair = pairs.get(id ?? "");
      if (dropped === undefined || id === undefined || pair === undefined) {
        skipped.add(schema);
        return [];
      }
      checked.add(id);
      const kept = [...pair.shown].filter((key) => !dropped.includes(key));
      const lost = [...ALWAYS_DROPPED, ...dropped].filter((key) =>
        pair.taken.has(key),
      );
      return [
        ...kept.map(
          (key) => `${at}: the preview's "${key}" reaches the confirmation`,
        ),
        ...lost.map(
          (key) => `${at}: "${key}" is dropped, but the confirmation takes it`,
        ),
      ];
    },
  );
  const unconfirmable = [...pairs]
    .filter(([, pair]) => pair.confirmable === 0)
    .map(([id]) => `${id}: no shape of its preview can be confirmed`);
  assert.deepEqual([...problems, ...unconfirmable], []);
  assert.deepEqual(
    Object.fromEntries(
      [...pairs]
        .filter(([, pair]) => pair.inputOnly.length > 0)
        .map(([id, pair]) => [id, pair.inputOnly]),
    ),
    INPUT_ONLY,
  );
  assert.deepEqual([...skipped].sort(), [...NOT_A_RAW_PREVIEW].sort());
  assert.deepEqual(
    [...cli].filter((id) => !checked.has(id)).sort(),
    Object.keys(UNCHECKED).sort(),
  );
});
