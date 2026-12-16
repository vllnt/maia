import {
  type ProjectToolRulesShowResult,
  TOOL_RULES_PATH,
  type ToolRule,
} from "@maiaos/protocol";
import { Effect, Schema } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import { wrapStoreRead } from "../storage/journal/index.js";
import type { StoreStatement } from "../storage/transaction/index.js";

import { readToolRulesFile } from "./file.js";
import {
  matchToolRules,
  type ToolRuleMatch,
  type ToolRuleSubject,
} from "./match.js";

/** A rule's automatic decision, with the words its receipt and the worker read. */
export type ToolRuleVerdict = ToolRuleMatch & { readonly reason: string };

/** The one read the rules take from the Node's connection. */
export type ToolRulesDatabase = {
  readonly prepare: (sql: string) => Pick<StoreStatement, "get">;
};

/** The request a rule may decide: its Session and what it asks. */
export type ToolRuleRequest = {
  readonly sessionId: string;
  readonly subject?: ToolRuleSubject;
};

/** A Project's allow, ask and deny rules, read from its versioned rules file. */
export type ToolRulesService = {
  /** Fails, naming the file and key, when the Session's Project holds an invalid rules file. */
  readonly check: (sessionId: string) => Effect.Effect<void, NodeRuntimeError>;
  readonly show: (
    projectId: string,
  ) => Effect.Effect<ProjectToolRulesShowResult, NodeRuntimeError>;
  /** The rule that decides the request, if one does; none leaves it to a person. */
  readonly verdict: (
    request: ToolRuleRequest,
  ) => Effect.Effect<ToolRuleVerdict | undefined, NodeRuntimeError>;
};

/** The canonical checkout of the Project's first repository holds the rules. */
const FIRST_ROOT = `(SELECT root_path FROM repositories
  WHERE repositories.project_id = %PROJECT% ORDER BY sequence LIMIT 1)`;

const projectSql = `SELECT ${FIRST_ROOT.replace("%PROJECT%", "projects.project_id")} AS rootPath
  FROM projects WHERE project_id = ?`;

const sessionSql = `SELECT ${FIRST_ROOT.replace("%PROJECT%", "workspaces.project_id")} AS rootPath,
    (SELECT path FROM workspace_checkouts
      WHERE workspace_checkouts.workspace_id = sessions.workspace_id
      AND role = 'primary') AS workingRoot
  FROM sessions
  JOIN workspaces ON workspaces.workspace_id = sessions.workspace_id
  WHERE sessions.session_id = ?`;

const decodeRoots = Schema.decodeUnknownSync(
  Schema.Struct({
    rootPath: Schema.NullOr(Schema.String),
    workingRoot: Schema.optional(Schema.NullOr(Schema.String)),
  }),
);

type Roots = ReturnType<typeof decodeRoots>;

const rootsReader =
  (database: ToolRulesDatabase, sql: string, missing: string) =>
  (id: string): Effect.Effect<Roots, NodeRuntimeError> =>
    Effect.flatMap(
      wrapStoreRead(() => database.prepare(sql).get(id)),
      (row) =>
        row === undefined
          ? Effect.fail(makeNodeRuntimeError("resource_not_found", missing))
          : Effect.try({
              catch: () =>
                makeNodeRuntimeError(
                  "storage_corrupt",
                  "The Project root is unreadable.",
                ),
              try: () => decodeRoots(row),
            }),
    );

const rulesAt = (rootPath: null | string) =>
  rootPath === null ? Effect.undefined : readToolRulesFile(rootPath);

const described = (rule: ToolRule): string =>
  rule.kind === "command"
    ? `commands starting "${rule.prefix}"`
    : `file changes at "${rule.path}"`;

const verdictOf = (match: ToolRuleMatch): ToolRuleVerdict => ({
  ...match,
  reason: `Rule ${String(match.number)} of ${TOOL_RULES_PATH} ${match.action === "deny" ? "denies" : "allows"} ${described(match.rule)}.`,
});

const verdictWith =
  (sessionRoots: ReturnType<typeof rootsReader>) =>
  ({ sessionId, subject }: ToolRuleRequest) =>
    subject === undefined
      ? Effect.undefined
      : Effect.gen(function* () {
          const { rootPath, workingRoot } = yield* sessionRoots(sessionId);
          const rules = yield* rulesAt(rootPath);
          const match =
            rules === undefined || rootPath === null
              ? undefined
              : matchToolRules(rules, subject, {
                  guardedRoots: [
                    rootPath,
                    ...(workingRoot ? [workingRoot] : []),
                  ],
                  root: workingRoot ?? rootPath,
                });
          return match === undefined ? undefined : verdictOf(match);
        });

const showWith =
  (projectRoots: ReturnType<typeof rootsReader>) => (projectId: string) =>
    projectRoots(projectId).pipe(
      Effect.flatMap(({ rootPath }) => rulesAt(rootPath)),
      Effect.map((rules) => ({
        method: "project.tool-rules.show" as const,
        projectId,
        rules: rules ?? [],
        source: rules === undefined ? ("none" as const) : ("file" as const),
      })),
    );

export const makeToolRulesService = (input: {
  readonly database: ToolRulesDatabase;
}): ToolRulesService => {
  const sessionRoots = rootsReader(
    input.database,
    sessionSql,
    "The Session was not found.",
  );
  return {
    check: (sessionId) =>
      sessionRoots(sessionId).pipe(
        Effect.flatMap(({ rootPath }) => rulesAt(rootPath)),
        Effect.asVoid,
      ),
    show: showWith(
      rootsReader(input.database, projectSql, "The Project was not found."),
    ),
    verdict: verdictWith(sessionRoots),
  };
};
