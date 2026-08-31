export type WorkspaceSidebar = "left" | "right";

export const workspaceSidebarPolicy = {
  left: { defaultWidth: 292, maximumWidth: 420, minimumWidth: 220 },
  right: { defaultWidth: 300, maximumWidth: 480, minimumWidth: 240 },
} as const;

export function resizeWorkspaceSidebar(input: {
  delta: number;
  side: WorkspaceSidebar;
  width: number;
}) {
  const policy = workspaceSidebarPolicy[input.side];
  const direction = input.side === "left" ? 1 : -1;
  return Math.min(
    policy.maximumWidth,
    Math.max(policy.minimumWidth, input.width + input.delta * direction),
  );
}
