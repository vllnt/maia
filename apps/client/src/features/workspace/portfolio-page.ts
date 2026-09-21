import type { InteractionTarget } from "@maiaos/client-core/interaction";
import type {
  PortfolioError,
  PortfolioProject,
  PortfolioService,
} from "@maiaos/client-core/portfolio";
import { Effect } from "effect";

export type PortfolioSelection =
  | {
      readonly containerId: string;
      readonly cursor?: string;
      readonly kind: "projects";
    }
  | { readonly cursor?: string; readonly kind: "containers" }
  | {
      readonly cursor?: string;
      readonly kind: "sessions";
      readonly target: PortfolioProject;
    }
  | {
      readonly kind: "session";
      readonly sessionId: string;
      readonly target: PortfolioProject;
    };
export type PortfolioPage = {
  readonly details?: readonly string[];
  readonly interactionTarget?: InteractionTarget;
  readonly next?: PortfolioSelection;
  readonly rows: readonly {
    readonly id: string;
    readonly label: string;
    readonly selection: PortfolioSelection;
  }[];
  readonly title: string;
};
const next = (selection: PortfolioSelection, cursor?: string) =>
  cursor === undefined ? {} : { next: { ...selection, cursor } };
const projects = (
  service: PortfolioService,
  selection: Extract<PortfolioSelection, { kind: "projects" }>,
): Effect.Effect<PortfolioPage, PortfolioError> =>
  service.projects(selection.containerId, selection.cursor).pipe(
    Effect.map((page) => ({
      rows: page.projects.map((item) => ({
        id: item.id,
        label: `${item.name} · ${item.id}`,
        selection: {
          kind: "sessions",
          target: {
            containerId: page.container.id,
            containerRevision: page.container.revision,
            projectId: item.id,
            projectRevision: item.revision,
            ...(selection.cursor === undefined
              ? {}
              : { membershipCursor: selection.cursor }),
          },
        },
      })),
      title: `${page.container.name} · ${page.container.id}`,
      ...next(selection, page.nextCursor),
    })),
  );
const sessions = (
  service: PortfolioService,
  selection: Extract<PortfolioSelection, { kind: "sessions" }>,
): Effect.Effect<PortfolioPage, PortfolioError> =>
  service.sessions(selection.target, selection.cursor).pipe(
    Effect.map((page) => ({
      rows: page.items.map((item) => ({
        id: item.id,
        label: item.id,
        selection: {
          kind: "session",
          sessionId: item.id,
          target: selection.target,
        },
      })),
      title: `Sessions · ${selection.target.projectId}`,
      ...next(selection, page.nextCursor),
    })),
  );
const session = (
  service: PortfolioService,
  selection: Extract<PortfolioSelection, { kind: "session" }>,
): Effect.Effect<PortfolioPage, PortfolioError> =>
  service.session(selection.target, selection.sessionId).pipe(
    Effect.map(({ session: item }) => ({
      details: [
        `Project: ${item.projectId}`,
        `Execution Workspace: ${item.workspaceId}`,
        `Revision: ${item.revision}`,
      ],
      interactionTarget: { projectId: item.projectId, sessionId: item.id },
      rows: [],
      title: item.id,
    })),
  );
export const loadPortfolioPage = (
  service: PortfolioService,
  selection: Exclude<PortfolioSelection, { readonly kind: "containers" }>,
): Effect.Effect<PortfolioPage, PortfolioError> => {
  switch (selection.kind) {
    case "projects":
      return projects(service, selection);
    case "sessions":
      return sessions(service, selection);
    case "session":
      return session(service, selection);
  }
};
