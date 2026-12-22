import type { PreviewData } from "../..";
import type { GoalSession } from "../model";

/** Every Session a goal can point at: the Projects' rows and the Agents' rows. */
export const goalSessionsOf = (
  data: PreviewData,
): Readonly<Record<string, GoalSession>> => {
  const projectRows = data.projects.flatMap((project) =>
    project.sessions.map((session): GoalSession => ({
      ...session,
      projectId: project.id,
    })),
  );
  const agentRows = Object.values(data.agentSessions ?? {}).flat();
  return Object.fromEntries(
    [...projectRows, ...agentRows].map((session) => [session.id, session]),
  );
};
