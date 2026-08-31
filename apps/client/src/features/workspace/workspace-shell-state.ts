import { useCallback, useState } from "react";

import {
  resizeWorkspaceSidebar,
  workspaceSidebarPolicy,
} from "./workspace-shell-model";

export function useWorkspaceShellState() {
  const [leftSidebarWidth, setLeftSidebarWidth] = useState<number>(
    workspaceSidebarPolicy.left.defaultWidth,
  );
  const [rightSidebarWidth, setRightSidebarWidth] = useState<number>(
    workspaceSidebarPolicy.right.defaultWidth,
  );
  const resizeLeftSidebar = useCallback((delta: number) => {
    setLeftSidebarWidth((width) =>
      resizeWorkspaceSidebar({ delta, side: "left", width }),
    );
  }, []);
  const resizeRightSidebar = useCallback((delta: number) => {
    setRightSidebarWidth((width) =>
      resizeWorkspaceSidebar({ delta, side: "right", width }),
    );
  }, []);
  return {
    leftSidebarWidth,
    resizeLeftSidebar,
    resizeRightSidebar,
    rightSidebarWidth,
  };
}
