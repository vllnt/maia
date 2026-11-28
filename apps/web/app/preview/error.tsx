"use client";

import { ErrorPanel } from "../../src/preview-shell/frame-pages";

/** A page under `/preview` failed: the frame stays, the centre offers a retry. */
const PreviewError = ({
  retry,
}: {
  readonly error: Error;
  readonly retry: () => void;
}) => <ErrorPanel onRetry={retry} />;

export default PreviewError;
