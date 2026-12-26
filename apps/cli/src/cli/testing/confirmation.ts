import { TWO_PHASE_FLAGS } from "../../command-line/index.js";
import { exampleFor, parseUsage, treeNodes } from "../../command-tree/index.js";

/**
 * The confirmation contract of every two-phase usage in the tree: it takes
 * `--dry-run`, `--confirm-stdin` and `--yes` one at a time, `--no-input`
 * without one fails and names them, and `--yes` counts as a confirmation. The
 * tree supplies the table, so a new two-phase leaf cannot skip the contract.
 *
 * The Node here answers every request with an error, so no run applies a
 * change. The shared engine test and each family's tests prove that `--yes`
 * previews, then confirms with the digest the preview returned.
 */
export const TWO_PHASE_USAGES = treeNodes()
  .flatMap((node) =>
    node.forms.map((form) => ({
      path: node.path.join(" "),
      usage: form.usage,
    })),
  )
  .filter(({ usage }) => TWO_PHASE_FLAGS.some((flag) => usage.includes(flag)));
export const REFUSAL = /No person can confirm|Preview with/u;
export const ONE_OF = /Use one of '--confirm-stdin', '--dry-run', '--yes'\./u;
export const UNKNOWN_OPTION = /unknown option/iu;
/** These preview before they refuse, because no change or an unreachable host needs no confirmation; their own tests hold the refusal. */
export const PREVIEWS_FIRST = new Set([
  "connection install",
  "connection update",
  "connection update-policy set",
  "node install",
  "node remove",
  "setup",
]);
/** The reads a leaf makes to name its target before it reads its confirmation mode. */
export const LOOKUPS = new Set(["node.remote.list", "reference.resolve"]);
/** Examples whose placeholders the grammar leaves free but the command checks: a Session adopts by a native ID in a Workspace, a grant names a connection ID, a spawn names an executor. */
const CONFIRM_EXAMPLES = new Map([
  [
    "connection grant set",
    "connection grant set connection_1 --project project_1",
  ],
  [
    "routine move",
    "routine move routine_1 --project project_1 --expected-revision 1",
  ],
  [
    "session adopt",
    "session adopt claude:00000000-0000-4000-8000-000000000001 --workspace workspace_1",
  ],
  [
    "session attach",
    "session attach --runtime claude-code --external-id 00000000-0000-4000-8000-000000000001",
  ],
  [
    "session spawn",
    "session spawn session_1 --harness codex-cli --workspace workspace_1",
  ],
]);

/** The usage's generated example without its confirmation flags: the arguments a person types first. */
export const confirmationArguments = (path: string, usage: string) =>
  (
    CONFIRM_EXAMPLES.get(path) ??
    exampleFor(parseUsage(usage)).replace(/^maia /u, "")
  )
    .split(" ")
    .filter((token) => !TWO_PHASE_FLAGS.includes(token));
