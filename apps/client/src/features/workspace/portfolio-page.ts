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
export const loadPortfolioPage = (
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
