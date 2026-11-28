"use client";

import { ErrorPanel } from "../../../../../../src/preview-shell/frame-pages";

/** A Project page failed to read: its tabs and the frame stay. */
const ProjectError = ({
  retry,
}: {
  readonly error: Error;
  readonly retry: () => void;
}) => <ErrorPanel onRetry={retry} />;

export default ProjectError;
