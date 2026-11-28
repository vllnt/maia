import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: { absolute: "Workspace · Maia", template: "%s · Maia" },
};

/**
 * One Workspace of the Node. The server cannot know the Node's ids (the
 * browser holds the Node session), so the pages below check them in the
 * browser once the Node answered. The frame around it lives in the
 * `/preview` layout; `modal` holds a goal's drawer over the list.
 */
const WorkspaceLayout = ({
  children,
  modal,
}: {
  readonly children: ReactNode;
  readonly modal: ReactNode;
}) => (
  <>
    {children}
    {modal}
  </>
);

export default WorkspaceLayout;
