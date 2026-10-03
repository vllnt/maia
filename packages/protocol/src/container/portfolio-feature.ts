import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
} from "../feature/descriptor/index.js";
import { DEFAULT_SESSION_LIST_PAGE_SIZE } from "../session/index.js";

/** Portfolio read projections grant no resource authority. */
export const PORTFOLIO_FEATURE_OPERATIONS = [
  {
    method: "container.list",
    nodeHandler: "container",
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
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "listContainers" },
  },
  {
    method: "container.show",
    nodeHandler: "container",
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
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "showContainer" },
  },
  {
    method: "container.index.list",
    nodeHandler: "container",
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
      cli: true,
      coordinator: {
        description:
          "List every Workspace with its Projects (ID, name, repository path) and Project count. limit counts rows: a Project, or a Workspace with none; a Workspace cut by the page continues first on the next. First page: omit afterCursor; next page: afterCursor set to the result nextCursor.",
        destructive: false,
        readOnly: true,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "listContainerIndex" },
  },
  {
    method: "session.list",
    nodeHandler: "session",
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
      cli: true,
      coordinator: {
        description: `List Sessions with state, revision and attention: one Project, or the whole Node without projectId; filter by states or attention: true. First page: omit afterCursor; next page: afterCursor set to the result nextCursor. limit defaults to ${String(DEFAULT_SESSION_LIST_PAGE_SIZE)}.`,
        destructive: false,
        readOnly: true,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "listSessions" },
  },
  {
    method: "session.show",
    nodeHandler: "session",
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
      cli: true,
      coordinator: {
        description:
          "Show one Session: state, revision (needed by every Session mutation) and executor.",
        destructive: false,
        readOnly: true,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "showSession" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];
export const PORTFOLIO_FEATURE = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "portfolio",
  operations: PORTFOLIO_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/portfolio/v1",
});
