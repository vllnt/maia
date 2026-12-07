import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

const AGENT = {
  access: "human-only",
  reason: "An editor opens on a person's screen; agents never open one.",
} as const;

/**
 * Open in editor (WORKBENCH E1): a person opens a Session's worktree, a
 * Project's folder or one file of either in an editor on the Node's machine.
 * Loopback alone, and an operator credential alone: the editor opens on the
 * screen of the machine the caller sits at, and the list names the host's
 * applications. No Session tool: agents never open windows on a screen.
 */
export const EDITOR_FEATURE_OPERATIONS = [
  {
    method: "editor.list",
    nodeHandler: "editor",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "none",
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: false,
      risk: "read",
    },
    primitives: ["read"],
    projections: {
      agent: AGENT,
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      loopbackOnly: true,
      mobile: false,
      operatorOnly: true,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "call" },
  },
  {
    method: "editor.open",
    nodeHandler: "editor",
    policy: {
      confirmation: "none",
      effectClass: "native-reconcilable",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: false,
      risk: "reversible",
    },
    primitives: ["receipt"],
    projections: {
      agent: AGENT,
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      loopbackOnly: true,
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "call" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const EDITOR_FEATURE: MaiaOperationsFeature<
  "editor",
  typeof EDITOR_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "editor",
  operations: EDITOR_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/editor/v1",
});
