import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/**
 * GitHub pull requests (PR1, D-233, D-461). By default the Node reads them
 * through the host's own signed-in `gh` CLI under host authority; a person
 * may instead create a GitHub App Connection with the App's ID, its
 * installation and its private key, which the Node keeps in its secret store
 * and never returns. `pr link` records a Session's pull request; `pr watch` is
 * the grant that lets the Node poll it and queue a turn on that Session for a
 * failed check, passing checks, a merge conflict, a merge or close, or a
 * review or comment by an allow-listed author. The Node polls and opens no
 * inbound webhook. It reads pull requests, checks, reviews and comments; it
 * never opens, pushes or merges one: the harness and the Node's git login do
 * that.
 *
 * Each change is reversible (`connection github revoke`, `pr watch` off), so
 * it takes one step with a command ID and a receipt, not a confirmation.
 */
export const GITHUB_FEATURE_OPERATIONS = [
  {
    method: "connection.github.create",
    nodeHandler: "github",
    policy: {
      confirmation: "none",
      effectClass: "native-idempotent",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: false,
      risk: "reversible",
    },
    primitives: ["receipt"],
    projections: {
      agent: {
        access: "human-only",
        reason:
          "A person creates a GitHub Connection and hands its App key to the Node; an Agent never does.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      loopbackOnly: true,
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "createGithubConnection" },
  },
  {
    method: "connection.github.show",
    nodeHandler: "github",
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
      agent: {
        access: "unsupported",
        reason:
          "Agent definitions may not request GitHub Connection reads yet.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "showGithubConnections" },
  },
  {
    method: "connection.github.revoke",
    nodeHandler: "github",
    policy: {
      confirmation: "none",
      effectClass: "native-idempotent",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: true,
      risk: "reversible",
    },
    primitives: ["receipt"],
    projections: {
      agent: {
        access: "human-only",
        reason: "Only a person revokes a GitHub Connection.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "revokeGithubConnection" },
  },
  {
    method: "pr.link",
    nodeHandler: "github",
    policy: {
      confirmation: "none",
      effectClass: "native-idempotent",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: false,
      risk: "reversible",
    },
    primitives: ["receipt"],
    projections: {
      agent: {
        access: "human-only",
        reason: "Only a person links a pull request to a Session.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "linkPullRequest" },
  },
  {
    method: "pr.status",
    nodeHandler: "github",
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
      agent: {
        access: "unsupported",
        reason:
          "Agent definitions may not request pull request status reads yet.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "showPullRequestStatus" },
  },
  {
    method: "pr.watch",
    nodeHandler: "github",
    policy: {
      confirmation: "none",
      effectClass: "native-idempotent",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: true,
      risk: "reversible",
    },
    primitives: ["receipt"],
    projections: {
      agent: {
        access: "human-only",
        reason:
          "Only a person lets the Node watch a pull request and queue turns on its Session.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "watchPullRequest" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const GITHUB_FEATURE: MaiaOperationsFeature<
  "github",
  typeof GITHUB_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "github",
  operations: GITHUB_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/github/v1",
});
