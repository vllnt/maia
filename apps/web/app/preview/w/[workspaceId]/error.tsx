"use client";

import { ErrorPanel } from "../../../../src/preview-shell/frame-pages";

/** A Workspace page failed to read: the frame stays, the centre offers a retry. */
const WorkspaceError = ({
  retry,
}: {
  readonly error: Error;
  readonly retry: () => void;
}) => <ErrorPanel onRetry={retry} />;

export default WorkspaceError;
