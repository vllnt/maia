import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";

/** Non-test production `.ts` files under `directory`, skipping `migrations/` and `testing/`. */
export const sourceFiles = (directory: string): readonly string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "migrations" || entry.name === "testing"
        ? []
        : sourceFiles(path);
    }
    return path.endsWith(".ts") && !/\.(?:d|spec|test)\.ts$/u.test(path)
      ? [path]
      : [];
  });

// This guard is a heuristic over source text. The behavioural tests in
// settle.test.ts are the proof that every writer settles.
export type Declaration = {
  readonly body: string;
  readonly exported: boolean;
  readonly name: string;
  readonly path: string;
};

/** The top-level declarations of a file, each with its path, export flag, name and text. */
export const declarationsOf = (
  path: string,
  text: string,
): readonly Declaration[] =>
  text
    .split(/^(?=(?:export )?(?:async )?(?:const|function) )/mu)
    .map((body) => {
      const match = /^(export )?(?:async )?(?:const|function) (\w+)/u.exec(
        body,
      );
      return {
        body,
        exported: match?.[1] !== undefined,
        name: match?.[2] ?? "",
        path,
      };
    });

export type ImportTarget =
  undefined | { readonly exported: string; readonly from: string };

export type ScopeFile = {
  readonly declarations: readonly Declaration[];
  readonly imports: ReadonlyMap<string, ImportTarget>;
  readonly path: string;
};

export type Scope = ReadonlyMap<string, ScopeFile>;

const calls = (body: string, name: string): boolean =>
  name !== "" &&
  body.includes(name) &&
  new RegExp(`(?<![.\\w$])${name}\\s*\\(`, "u").test(body);

/** Named value imports in `path`, mapping direct `./<sibling>.js` targets and marking others ambiguous. */
export const importsOf = (path: string, text: string): ScopeFile["imports"] =>
  [...text.matchAll(/^import\s*\{([^}]+)\}\s*from\s*["']([^"']+)["']/gmu)]
    .flatMap(([, list = "", source = ""]) => {
      const stem = /^\.\/([^/]+)\.js$/u.exec(source)?.[1];
      const from =
        stem === undefined ? undefined : join(dirname(path), `${stem}.ts`);
      return list
        .replaceAll(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu, "")
        .split(",")
        .flatMap((raw) => {
          const match = /^(?!type\s)(\w+)(?:\s+as\s+(\w+))?$/u.exec(raw.trim());
          if (match === null) return [];
          const [, exported = "", local = exported] = match;
          return [
            [
              local,
              from === undefined ? undefined : { exported, from },
            ] as const,
          ];
        });
    })
    .reduce((map, [local, target]) => {
      map.set(local, map.has(local) ? undefined : target);
      return map;
    }, new Map<string, ImportTarget>());

/** Resolves a standalone identifier in `path`: local first, else exported sibling import. */
export const resolve = (
  scope: Scope,
  path: string,
  local: string,
): Declaration | undefined => {
  const file = local === "" ? undefined : scope.get(path);
  if (file === undefined) return undefined;
  const locals = file.declarations.filter(({ name }) => name === local);
  if (locals.length > 0)
    return locals.length === 1 && !file.imports.has(local)
      ? locals[0]
      : undefined;
  const target = file.imports.get(local);
  if (target === undefined) return undefined;
  const hit = (scope.get(target.from)?.declarations ?? []).filter(
    (d) => d.exported && d.name === target.exported,
  );
  return hit.length === 1 ? hit[0] : undefined;
};

/** Declarations in `scope` that `caller` invokes locally or via a direct sibling import. */
export const calledBy = (
  scope: Scope,
  caller: Declaration,
): readonly Declaration[] => {
  const file = scope.get(caller.path);
  if (file === undefined) return [];
  const names = new Set([
    ...file.declarations.map(({ name }) => name),
    ...file.imports.keys(),
  ]);
  return [...names].flatMap((name) => {
    const target = calls(caller.body, name)
      ? resolve(scope, caller.path, name)
      : undefined;
    return target === undefined || target === caller ? [] : [target];
  });
};

export const reaches = (
  scope: Scope,
  search: {
    readonly from: readonly Declaration[];
    readonly seen?: ReadonlySet<Declaration>;
    readonly targets: ReadonlySet<Declaration>;
  },
): boolean => {
  const [current, ...rest] = search.from;
  if (current === undefined) return false;
  if (search.targets.has(current)) return true;
  const seen = search.seen ?? new Set<Declaration>();
  if (seen.has(current))
    return reaches(scope, { from: rest, seen, targets: search.targets });
  const nextSeen = new Set([...seen, current]);
  const next = [...new Set([...rest, ...calledBy(scope, current)])].filter(
    (d) => !nextSeen.has(d),
  );
  return reaches(scope, {
    from: next,
    seen: nextSeen,
    targets: search.targets,
  });
};

const runnersOf = (
  scope: Scope,
  all: readonly Declaration[],
  helper: string,
): ReadonlySet<Declaration> =>
  new Set(
    all.filter(
      (d) =>
        d.name !== "" &&
        d.name !== helper &&
        /\bmutateTurn\s*\(/u.test(d.body) &&
        calledBy(scope, d).some(({ name }) => name === helper),
    ),
  );

/**
 * A `helper:` exemption holds when every declaration of `helper` in `scope`
 * marks the Session, and every entry (the writer if it passes `mutateTurn:`
 * inline, else every caller in its file or an importing sibling) passes
 * `mutateTurn` and reaches a runner calling `mutateTurn(` and `helper`.
 */
export const helperServes = (
  scope: Scope,
  writer: Declaration,
  helper: string,
): boolean => {
  if (!/^\w+$/u.test(helper)) return false;
  const all = [...scope.values()].flatMap(({ declarations }) => declarations);
  const helpers = all.filter(({ name }) => name === helper);
  if (
    helpers.length === 0 ||
    !helpers.every(({ body }) => calls(body, "markSessionActivity"))
  )
    return false;
  const runners = runnersOf(scope, all, helper);
  const entries = writer.body.includes("mutateTurn:")
    ? [writer]
    : all.filter(
        (d) =>
          d !== writer && d.name !== "" && calledBy(scope, d).includes(writer),
      );
  return (
    entries.length > 0 &&
    entries.every(
      (entry) =>
        (entry === writer || /\bmutateTurn\b/u.test(entry.body)) &&
        reaches(scope, { from: [entry], targets: runners }),
    )
  );
};

const scopeFile = (
  path: string,
  text: string,
  declarations: readonly Declaration[] = declarationsOf(path, text),
): ScopeFile => ({ declarations, imports: importsOf(path, text), path });

const scopeOf = (
  primary: ScopeFile,
  siblings: readonly (readonly [string, string])[],
): Scope =>
  new Map([
    [primary.path, primary],
    ...siblings.map(
      ([siblingPath, source]) =>
        [siblingPath, scopeFile(siblingPath, source)] as const,
    ),
  ]);

/**
 * The writers in one file that neither mark the Session nor hold a valid
 * exemption. `helper:` exemptions resolve across explicit sibling imports.
 */
export const unmarkedIn = (
  path: string,
  text: string,
  options: {
    readonly exemptions: ReadonlyMap<string, string>;
    readonly siblings?: readonly (readonly [string, string])[];
    readonly writes: RegExp;
  },
): readonly string[] => {
  const declarations = declarationsOf(path, text);
  const unmarked = declarations.filter(
    ({ body }) =>
      options.writes.test(body) && !body.includes("markSessionActivity"),
  );
  if (unmarked.length === 0) return [];
  const scope = scopeOf(
    scopeFile(path, text, declarations),
    options.siblings ?? [],
  );
  return unmarked
    .filter((writer) => {
      const reason = options.exemptions.get(`${path}#${writer.name}`);
      return (
        reason === undefined ||
        (reason.startsWith("helper:") &&
          !helperServes(scope, writer, reason.slice("helper:".length)))
      );
    })
    .map(({ name }) => `${path}#${name}`);
};
