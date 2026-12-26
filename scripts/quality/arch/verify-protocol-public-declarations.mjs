import console from "node:console";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import process from "node:process";

import ts from "typescript";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";

const maximumDeclarationBytes = 256 * 1024;
/**
 * Bytes of declarations one package export may reach: the package entry
 * measured 2,170,544 B with the harness install, Project page and code host
 * list scopes, the synced Skills of `session.show` and `session.pin`, plus
 * 8 KiB. The Project page contract names its Page and block types instead of
 * expanding them in every result (73 KB down to 15 KB), and the code host
 * results name their access, item and freshness types the same way;
 * `session.pin`'s result expands the Session as every Session result does.
 * With `session.search`, linking and unlinking a Session's pull requests
 * measures 2,184,011 B: the `pr.unlink` descriptor, the `pulls`
 * Session tool projections and the address and summary contract types.
 * `session.unarchive` on top of it measures 2,193,071 B: its result expands
 * the Session as every Session result does. The goal's versions and history
 * and the first goal of `session.create` bring it to 2,194,474 B.
 * The browser scope (BROWSER-1) takes it to 2,222,985 B. The two secret use
 * operations (a one-use reference and the request that spends it) add their
 * schemas and registry descriptors: 2,237,233 B.
 * `session.settings.set` (EFFORT-SWITCH) takes it to 2,245,412 B: its result
 * expands the Session as every Session result does, and its event joins the
 * Session event union.
 * `migration.plan.check`, whose parameters name the create input of four
 * classes and whose result names what a refused item needs, measures
 * 2,257,944 B together with the must-read text (MUSTREAD-1).
 * The source-control scope (SOURCE-CONTROL) on top of it measures 2,263,651 B.
 * Finishing a Claude Code sign-in with a pasted code (`connection.login.complete`
 * and its result) and the sign-in owner kind, which every Claude Code
 * authorization result names, bring it to 2,273,854 B.
 * Project Pages (KNOWLEDGE K1) and each harness's copy of the Maia skills
 * (`maiaSkills` in the skills sync result) bring it to 2,282,058 B.
 * The MCP server registry scope and the per-Session tool and server
 * selection on Agents and `session.create` bring it to
 * 2,302,127 B.
 * `goal.list`, `board.task.list`'s `inProjectId` and a Page show's
 * evaluated live blocks, whose `projectPageLiveSchema` names the six bound
 * reads' results (KNOWLEDGE K2), on top of it, bring it to 2,327,281 B.
 * Open in editor (WORKBENCH E1: `editor.list` and `editor.open`) brings it
 * to 2,335,949 B.
 * A routine's target `sessionId` on its template and `routine.update` bring
 * it to 2,344,935 B.
 * Session triggers (SESSION-TRIGGERS A: `trigger.create`, `list`, `show`
 * and `cancel`, the `waiting` status and the `trigger.*` events) bring it to
 * 2,370,912 B.
 * The saved Session tool-set edit (`session.tools.*`, #316) and find in a
 * Session's history (`session.history.search`) each fit the headroom alone;
 * landed together they bring it to 2,381,188 B.
 * The Project links scope (PROJECT-LINKS) brings it to 2,394,387 B.
 * The Node snapshot scope (`node.snapshot.create` and
 * `node.snapshot.restore.preview` with the manifest) beside it brings it
 * to 2,407,127 B.
 * A Session's background jobs (`session.background.list`, `.mark` and
 * `.cancel.preview`/`.confirm`) beside it bring it to 2,426,369 B.
 * A person's Session triage (`session.read.mark`, `session.snooze.set` and
 * `clear`, with `unread` and `snoozedUntil`) beside it brings it to
 * 2,438,160 B.
 * The Node snapshot restore confirmation (`node.snapshot.restore.confirm`,
 * and the preview's confirmation, live Sessions and secret references)
 * beside it brings it to 2,447,846 B.
 * Reading a linked pull request's check logs and rerunning its failed checks
 * behind a person's confirmation (`pr.checks.log.read`,
 * `pr.checks.rerun.*`) beside it bring it to 2,458,088 B. Shipping a
 * Session's work and merging a pull request behind a person's confirmation
 * (`session.git.ship.*`, `pr.merge.*`) bring it to 2,475,426 B.
 * Project archive and restore (PROJECT-LIFECYCLE: four preview and confirm
 * schemas, and the optional archive time every Project result now expands)
 * beside it bring it to 2,488,475 B.
 * A Session's dev server preview (`browser.preview.start` and `.stop`, their
 * results, and the dev script a setup preview names) brings it to
 * 2,497,985 B.
 * Raise it with the measured value and the reason, as the file ceilings below.
 */
const maximumGraphBytes = 2_497_985 + 8 * 1024;
/**
 * Exports with their own byte ceiling; every other export keeps the shared
 * limit above. The terminal scope's split by responsibility (child-scope
 * entries for the live terminal and the wait pattern, and the model files
 * its public types name) adds their import headers to the package entry,
 * measured 2,517,918 B (2,504,400 B before the split). The controller fence
 * stays private, so three parameter schemas spell out its shape as before.
 * The execution, orchestration and integration-authorization splits by
 * responsibility add their three entries and import headers to it, measured
 * 2,519,476 B (2,517,918 B before the split). The scope entries for the moved
 * policy, format and contract files add their import headers to it too,
 * measured 2,525,406 B.
 * The interaction, project-workspace and connection splits by responsibility
 * add the import headers of ten scope entries and seven scope contract files
 * to it, measured 2,534,655 B. The board split by responsibility adds the
 * import headers of five scope entries and five scope contract files to it,
 * measured 2,539,693 B. The project-page split by responsibility adds the
 * import headers of one scope entry and one scope contract file to it,
 * measured 2,540,689 B. The local-node folder split adds one scope entry
 * (the receipt-list index declaration) and longer import paths to it,
 * measured 2,540,863 B.
 */
export const maximumGraphBytesByExport =
  /** @type {Readonly<Record<string, number>>} */ (
    Object.freeze({ ["."]: 2_540_863 })
  );
/**
 * Declaration files that each package export may reach, measured after source
 * organization SO6d routed every public import through Effect-free scope
 * entries (D-062). The package entry was 73 files before; its scope indexes
 * and the per-family contract files account for the growth. The feature
 * registry reaches the voice and container feature descriptors through those
 * scopes' entries. Re-measured after deleting the unused contract re-exports
 * and naming the relay contract's runtime-schema import, so no voice or
 * feature export reaches the package entry any more. The Run ledger scope
 * entry and its contract add two files to the package entry (S19). The feature
 * registry grew from 16 to 28 when the Desktop catalog added nine descriptor
 * files and its constants started naming their types by reference, which cut
 * its declarations from 180 KB to 130 KB instead of copying every literal type
 * twice. The session-guard scope entry and its contract add two more (S18),
 * the discovery scope entry and its contract two more (S11), and the S12b
 * Session item stream scope (index, contract, policy) three more, and the S14
 * remote Node scope entry and its contract two more, and the S4b approval
 * scope entry and its contract two more, so the package entry measures 123.
 * The discovery descriptor that exposes onboarding's scan and adoption to
 * Desktop adds one file to the feature registry (29), and the S4b approval
 * descriptor one more (30), and the remote Node descriptor one more (31).
 * M0a moves every feature descriptor beside its scope (`<scope>/feature.ts`):
 * the package entry now reaches the eleven descriptors and the descriptor
 * types through their scope entries (136), and the feature registry reaches
 * those scope entries and the contracts they re-export (73 files, about
 * 656 KB instead of 147 KB). Seeding the coordinator tools adds the Project
 * guard, port lease and Run ledger descriptors (package entry 139) and their
 * scope entries and contracts plus the Node status descriptor (feature
 * registry 83 files, about 724 KB). Deriving the coordinator tools from the
 * descriptors lets the package entry reach the feature registry's entry,
 * registry and the Node status, voice and portfolio descriptors (142 files,
 * about 5 KB fewer bytes than before the derivation). Composing the
 * receipt-list filter from the descriptors in local-node adds that
 * composition's receipt-list declaration (143); since D-113 the filter is a
 * static list whose declaration checks it against the descriptor types, at
 * the same count. The reference scope (entry,
 * contract, policy and descriptor) adds four files to both the package entry
 * (147) and the feature registry (87). The release scope (entry, contract and
 * the version rules the publish scripts load as source) adds three files to the
 * package entry (150). The team Workspace scope (entry, contract, policy and
 * descriptor) adds four more to the package entry and the feature registry
 * (154 and 91). The machine principal scope (entry, contract and policy) adds
 * three files to the package entry (157), and the machine lease scope (entry,
 * contract and policy) three more (160). The Agents scope (entry, contract and
 * descriptor) adds three to the package entry and the feature registry (163
 * and 94). The routine scope (entry, contract, policy and descriptor) adds
 * four more to both (167 and 98). The event scope (entry, contract, registry and
 * format) adds four more to the package entry (171). The events.read
 * descriptor and its request and result schemas add two more to the package
 * entry (172). The feature registry imports the event scope through its entry,
 * which adds the scope's four files and the descriptor (103). The event-stream
 * scope (entry, contract and effect schema) adds three to the package entry (175).
 * The Session activity module, which the event registry imports for its
 * payload schema, adds one file to the package entry and the feature registry
 * (176 and 104).
 * The webhooks scope (entry, contract and schemas) and the lifecycle event
 * schemas add two files to the package entry and three to the feature
 * registry (178 and 107).
 * The reach scope (entry, contract and descriptor) adds three files to both
 * (181 and 110). Its address policy, which the endpoint schema and the Node
 * share, adds one more to both (182 and 111).
 * The executor scope (entry and policy) adds two files to the package entry
 * (184): approval, connection and the other scopes that name an executor id
 * import it, which the Session scope's entry could not give them without a
 * cycle. Its own export key (`./executor`, entry and policy) lets a client
 * read the ids without loading the package entry (2).
 * The pairing scope (entry, contract and descriptor) adds three files to the
 * package entry and the feature registry (187 and 114).
 * The GitHub scope (entry, contract and descriptor) adds three files to both
 * (190 and 117). The node-update scope (entry, contract, schemas and
 * descriptor) adds three more to both, measured (193 and 120). The goal
 * scope (entry, contract and descriptor) adds three more to both (196 and
 * 123); the event registry imports its payload schema. The skills sync scope
 * (entry, contract and descriptor) adds three more to both (199 and 126).
 * The Session placement scope (entry and contract) adds two files to both
 * (201 and 128).
 * B2 describes the 88 remaining request methods in seven new scope
 * descriptors (execution, harness, runtime, hold, integration authorization,
 * invocation context and provider): they add seven files to the package entry
 * (208), and the feature registry now reaches those scopes' entries and
 * contracts (174 files). The inbox scope (entry, contract and descriptor) adds
 * three more to both (211 and 177): its schemas reach the package entry and
 * the feature registry through the scope entry, as the approval scope's do.
 * The board task descriptor adds one file to the package entry, whose board
 * scope was already there, and the board entry, contract and descriptor add
 * three to the feature registry. Together with the inbox scope, measured (212
 * and 180). The secret scope (entry, contract and descriptor) adds three files
 * to both (215 and 183). The principal scope (entry, contract and descriptor)
 * adds three more to both, measured (218 and 186).
 * The Session command scope (entry, contract, policy and descriptor) adds
 * four more to both (222 and 190).
 * The webhooks policy, the signing-variable rule that the schema, the Node
 * and the environment-variable lint share, adds one more to both, measured
 * (223 and 191).
 * The Session defaults scope (entry and contract) adds two more to both,
 * measured (225 and 193).
 * The Session tool scope (entry, contract, groups and descriptor) adds four
 * files to both, since every feature descriptor names a tool group, and the
 * Session tool projection adds one more to the package entry, measured (230
 * and 197). The harness install scope (entry, contract and descriptor) adds
 * three more to both, measured (233 and 200). The Project page scope (entry,
 * contract and descriptor) adds three more to both (236 and 203); its contract
 * names a Page and a block in every result instead of expanding the six block
 * types again. The Session search scope (contract, effect schema and policy)
 * adds three more to both, measured (239 and 206). The Session unarchive
 * scope (entry and contract) adds two more to both, measured (241 and 208).
 * The Session mailbox scope (entry and policy) adds two more to both,
 * measured (243 and 210): its schemas left the Session schema file at its
 * size limit. The Node API observation schemas leave the local Node contract
 * at its size limit for the turn attachment read, one more file on the
 * package entry, measured (244 and 210). The browser scope (entry,
 * contract, policy and descriptor) adds four more to both, measured
 * (248 and 214). The migration scope (entry, contract, policy and
 * descriptor of `migration.plan.check`) adds four more to both, and the
 * source-control scope (entry, contract and descriptor) three more,
 * measured (255 and 221). The Node API endpoint schemas leave the local
 * Node contract at its size limit for the repository list, one more file
 * on the package entry, measured (256 and 221).
 * The MCP server registry scope (entry, contract and descriptor) adds
 * three more to both, measured (259 and 224).
 * The editor scope (entry, contract, policy and descriptor) adds four more
 * to both, measured (263 and 228).
 * The trigger scope (entry, contract, policy, sources and descriptor) adds
 * five more to both, measured (268 and 233).
 * The Node lifecycle, status and shutdown schemas leave the local Node
 * contract at its size limit for the Session tool-set edit, one more file
 * on the package entry, measured (269 and 233).
 * The Project links scope (entry, contract and descriptor) adds three
 * more to both, measured (272 and 236).
 * The Node snapshot scope (entry, contract, format and descriptor) adds
 * four more to both, measured (276 and 240).
 * The Session background-job sub-scope (entry, contract and schemas) adds
 * two more to both, measured (278 and 242).
 * The Session triage scope (entry and contract) adds two more to both,
 * measured (280 and 244).
 * The ship and merge sub-scopes (`session/ship`, `github/merge`: entry and
 * contract each) add four more to both, measured (284 and 248).
 * The UI spec scope (entry, catalog and contract) adds three more to the
 * package entry, measured (287).
 * The meta-tool scope (entry and contract) adds two more to the package
 * entry, measured (289).
 * The tool rules scope (entry, contract and policy) adds three more to the
 * package entry, measured (292); its descriptor adds one more there and
 * four to the feature registry, measured (293 and 252).
 * The extension export (entry, contract, findings and the two runtime
 * schema facade files) is its own export, measured (5).
 * The terminal scope's split by responsibility (child-scope entries for the
 * live terminal and the wait pattern, and the model files its public types
 * name) adds seventeen more to both, measured (310 and 269).
 * The execution, orchestration and integration-authorization scopes' split
 * by responsibility (one child-scope entry each for the operation, the
 * orchestration roll-up and the Claude Code contracts) adds three more to
 * both, and the execution candidate reaches the operation entry, measured
 * (313, 272 and 19).
 * Moving the shared policy, version, format, catalog and contract files of
 * the voice, Session, invocation-context, event, presentation and board task
 * folders into their own scopes adds eleven entries to both, measured (324
 * and 283). The voice orchestrator, the voice Pi relay and the invocation
 * context candidate reach those entries too, measured (10, 8 and 10).
 * The interaction, project-workspace and connection scopes (an entry each
 * for ten scopes, and a contract file each for seven of them, carved from the
 * parent contract) add seventeen more to both, measured (341 and 300).
 * The board scopes (an entry each for five scopes, and a contract file each,
 * carved from the board contract) add ten more to both, measured (351 and 310).
 * The project-page scope (an entry and a contract file, carved from the page
 * contract) adds two more to both, measured (353 and 312).
 * Moving the receipt-list and profile-location files of the local-node
 * folder into their own scopes adds one scope index.d.ts each: the root
 * entry reaches the receipt-list one (353 to 354) and the node-profile entry
 * reaches the profile-location one (2 to 3), measured. That is one new scope
 * index.d.ts per pure folder split, as in the earlier protocol splits.
 * Raise a ceiling together with its measured value
 * and reason; a new export key needs its own ceiling.
 */
export const maximumGraphFilesByExport =
  /** @type {Readonly<Record<string, number>>} */ (
    Object.freeze({
      ["."]: 354,
      ["./agent-definition"]: 8,
      ["./execution-candidate"]: 19,
      ["./executor"]: 2,
      ["./extension"]: 5,
      ["./feature-registry"]: 312,
      ["./invocation-context-candidate"]: 10,
      ["./node-profile"]: 3,
      ["./voice-orchestrator"]: 10,
      ["./voice-pi-relay"]: 8,
    })
  );
const forbiddenRuntimePattern = /^(?:(?:effect|zod)(?:\/|$)|@effect\/)/u;

/** @param {string} path */
const declarationPath = (path) => {
  if (path.endsWith(".d.ts")) return path;
  if (path.endsWith(".js")) return `${path.slice(0, -3)}.d.ts`;
  return `${path}.d.ts`;
};

/** @param {string} root @param {string} current @param {string} specifier */
const inspectDeclarationImport = (root, current, specifier) => {
  if (forbiddenRuntimePattern.test(specifier)) {
    return {
      findings: [
        `${relative(root, current)}: public declarations expose ${specifier}`,
      ],
      pending: [],
    };
  }
  if (!specifier.startsWith(".")) return { findings: [], pending: [] };

  const candidate = resolve(dirname(current), declarationPath(specifier));
  const candidateRelative = relative(root, candidate);
  return candidateRelative.startsWith("..") || isAbsolute(candidateRelative)
    ? {
        findings: [
          `${relative(root, current)}: declaration import escapes its package root`,
        ],
        pending: [],
      }
    : { findings: [], pending: [candidate] };
};

/** @param {string} root @param {string} current @param {import("node:fs").Stats} metadata */
const inspectDeclarationMetadata = (root, current, metadata) => {
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    return {
      bytes: 0,
      findings: [
        `${relative(root, current)}: declaration must be a regular file`,
      ],
      pending: [],
    };
  }
  if (metadata.size > maximumDeclarationBytes) {
    return {
      bytes: 0,
      findings: [
        `${relative(root, current)}: declaration exceeds ${String(maximumDeclarationBytes)} bytes`,
      ],
      pending: [],
    };
  }
  return false;
};

/** @param {string} root @param {string} current @param {string} content */
const inspectDeclarationContent = (root, current, content) => {
  const preprocessed = ts.preProcessFile(content, true, true);
  const references = [
    ...preprocessed.importedFiles,
    ...preprocessed.referencedFiles,
    ...preprocessed.typeReferenceDirectives,
  ];
  const results = references.map(({ fileName }) =>
    inspectDeclarationImport(root, current, fileName),
  );
  return {
    findings: results.flatMap(({ findings }) => findings),
    pending: results.flatMap(({ pending }) => pending),
  };
};

/** @param {string} root @param {string} current */
const readDeclaration = (root, current) => {
  if (!existsSync(current)) {
    return {
      bytes: 0,
      findings: [`${relative(root, current)}: declaration is missing`],
      pending: [],
    };
  }
  const metadata = lstatSync(current);
  const metadataFailure = inspectDeclarationMetadata(root, current, metadata);
  if (metadataFailure !== false) return metadataFailure;
  const content = readFileSync(current, "utf8");
  const result = inspectDeclarationContent(root, current, content);
  return {
    bytes: metadata.size,
    findings: result.findings,
    pending: result.pending,
  };
};

/**
 * @typedef {Readonly<{
 *   maximumBytes: number;
 *   maximumFiles: number;
 *   pending: ReadonlyArray<string>;
 *   root: string;
 *   totalBytes: number;
 *   visited: ReadonlySet<string>;
 * }>} DeclarationGraphState
 */

/**
 * @param {DeclarationGraphState} state
 * @returns {ReadonlyArray<string>}
 */
const inspectPendingDeclarations = (state) => {
  const { maximumBytes, maximumFiles, pending, root, totalBytes, visited } =
    state;
  const [current, ...remaining] = pending;
  if (current === undefined) return [];
  if (visited.has(current))
    return inspectPendingDeclarations({ ...state, pending: remaining });
  const nextVisited = new Set([...visited, current]);
  if (nextVisited.size > maximumFiles)
    return [`public declaration graph exceeds ${String(maximumFiles)} files`];
  const result = readDeclaration(root, current);
  const nextTotalBytes = totalBytes + result.bytes;
  if (nextTotalBytes > maximumBytes)
    return [
      ...result.findings,
      `public declaration graph exceeds ${String(maximumBytes)} bytes`,
    ];
  return [
    ...result.findings,
    ...inspectPendingDeclarations({
      ...state,
      pending: [...remaining, ...result.pending],
      totalBytes: nextTotalBytes,
      visited: nextVisited,
    }),
  ];
};

/**
 * Verify the declaration graph reachable through the public protocol entry,
 * rather than rejecting private implementation declarations shipped beside it.
 *
 * A subpath entry below the distribution root passes that root explicitly so
 * its sibling scopes stay inside the package boundary.
 *
 * @param {string} entryPath
 * @param {string} [declarationRoot]
 * @param {Readonly<{ bytes?: number; files?: number }>} [limits]
 * @returns {ReadonlyArray<string>}
 */
export const inspectProtocolPublicDeclarations = (
  entryPath,
  declarationRoot = dirname(resolve(entryPath)),
  limits = {},
) => {
  const { bytes = maximumGraphBytes, files = Number.POSITIVE_INFINITY } =
    limits;
  const absoluteEntry = resolve(entryPath);
  const absoluteRoot = resolve(declarationRoot);
  const entryRelative = relative(absoluteRoot, absoluteEntry);
  if (entryRelative.startsWith("..") || isAbsolute(entryRelative))
    return [`${entryPath}: declaration entry is outside its package root`];
  return inspectPendingDeclarations({
    maximumBytes: bytes,
    maximumFiles: files,
    pending: [absoluteEntry],
    root: absoluteRoot,
    totalBytes: 0,
    visited: new Set(),
  });
};

/**
 * The files and bytes of the declaration graph a public entry reaches, which
 * `pnpm metrics` records per export. Findings stay with the verifier above.
 * @param {string} entryPath
 * @param {string} [declarationRoot]
 * @returns {Readonly<{ bytes: number; files: number }>}
 */
export const measureProtocolDeclarationGraph = (
  entryPath,
  declarationRoot = dirname(resolve(entryPath)),
) => {
  const root = resolve(declarationRoot);
  /**
   * @param {ReadonlyArray<string>} pending @param {ReadonlySet<string>} visited @param {number} bytes
   * @returns {Readonly<{ bytes: number; files: number }>}
   */
  const walk = (pending, visited, bytes) => {
    const [current, ...remaining] = pending;
    if (current === undefined) return { bytes, files: visited.size };
    if (visited.has(current)) return walk(remaining, visited, bytes);
    const result = readDeclaration(root, current);
    return walk(
      [...remaining, ...result.pending],
      new Set([...visited, current]),
      bytes + result.bytes,
    );
  };
  return walk([resolve(entryPath)], new Set(), 0);
};

/** Every scope entry (index.d.ts) below the distribution root. @param {string} directory @returns {ReadonlyArray<string>} */
const scopeEntries = (directory) =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return scopeEntries(path);
    return entry.name === "index.d.ts" ? [path] : [];
  });

/** Scope entries whose declarations reach Effect or Zod. @param {string} distribution */
const leakingScopeEntries = (distribution) => [
  ...new Set(
    scopeEntries(distribution).flatMap((entry) =>
      inspectProtocolPublicDeclarations(entry, distribution)
        .filter((finding) => finding.includes(": public declarations expose "))
        .map(
          (finding) =>
            `scope entry ${relative(distribution, entry)}: ${finding}`,
        ),
    ),
  ),
];

/**
 * Checks one package export against its file ceiling and its byte ceiling,
 * the shared one unless the export has its own.
 * @param {string} packageDirectory
 * @param {Readonly<Record<string, number>>} ceilings
 * @param {Readonly<Record<string, number>>} byteCeilings
 * @returns {(entry: [string, { types: string }]) => ReadonlyArray<string>}
 */
const inspectPackageExport =
  (packageDirectory, ceilings, byteCeilings) =>
  ([key, target]) => {
    const files = ceilings[key];
    if (files === undefined)
      return [`${key}: export has no declaration graph ceiling`];
    return inspectProtocolPublicDeclarations(
      join(packageDirectory, target.types),
      join(packageDirectory, "dist"),
      { bytes: byteCeilings[key] ?? maximumGraphBytes, files },
    ).map((finding) => `${key}: ${finding}`);
  };

/**
 * Verify every export of a built package against its ceiling, and every scope
 * entry for Effect or Zod declarations: an index.ts never re-exports them, so
 * a public entry can import any scope's index (D-062).
 * @param {string} packageDirectory
 * @param {Readonly<Record<string, number>>} [ceilings]
 * @param {Readonly<Record<string, number>>} [byteCeilings]
 * @returns {ReadonlyArray<string>}
 */
export const inspectProtocolPackage = (
  packageDirectory,
  ceilings = maximumGraphFilesByExport,
  byteCeilings = maximumGraphBytesByExport,
) => {
  const manifest =
    /** @type {{ exports: Record<string, { types: string }> }} */ (
      JSON.parse(readFileSync(join(packageDirectory, "package.json"), "utf8"))
    );
  const distribution = join(packageDirectory, "dist");
  const exportFindings = Object.entries(manifest.exports).flatMap(
    inspectPackageExport(packageDirectory, ceilings, byteCeilings),
  );
  const staleFindings = Object.keys(ceilings)
    .filter((key) => !(key in manifest.exports))
    .map((key) => `${key}: ceiling names no package export`);
  return [
    ...exportFindings,
    ...staleFindings,
    ...leakingScopeEntries(distribution),
  ];
};

const run = () => {
  const [flag, packageDirectory, ...unexpected] = process.argv.slice(2);
  if (
    flag !== "--package" ||
    packageDirectory === undefined ||
    unexpected.length > 0
  ) {
    throw new Error(
      "Usage: verify-protocol-public-declarations.mjs --package <package directory>",
    );
  }
  const findings = inspectProtocolPackage(
    resolve(repositoryRoot, packageDirectory),
  );
  findings.forEach((finding) => {
    console.error(finding);
  });
  if (findings.length > 0) process.exitCode = 1;
};

if (isDirectRun(import.meta.url)) {
  try {
    run();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
