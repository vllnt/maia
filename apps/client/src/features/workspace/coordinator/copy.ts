export const COORDINATOR_ABSENT_LABEL = "No Workspace context";

export const coordinatorResourceLabel = (value: string): string => {
  if (value.startsWith("project_")) return `Project ID: ${value}`;
  if (value.startsWith("repository_")) return `Repository ID: ${value}`;
  if (value.startsWith("workspace_")) return `Workspace ID: ${value}`;
  return `ID: ${value}`;
};
