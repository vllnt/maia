import { Alert, AlertDescription, Spinner } from "@vllnt/ui";

/** What the page says while the Node does not answer. */
export const RESTARTING_TITLE = "Node restarting";

/**
 * A Node that does not answer may be restarting (an update restarts it), so
 * the page says so and tries again by itself. The retries decide whether
 * this turns into an error. The title is a plain line: the library's alert
 * title is a fixed level-five heading, which skips the page's outline.
 */
export const Restarting = () => (
  <Alert data-testid="node-restarting" role="status">
    <AlertDescription className="flex items-center gap-2 font-semibold text-foreground">
      <Spinner size="sm" />
      {RESTARTING_TITLE}
    </AlertDescription>
    <AlertDescription>
      The Node is not answering. This page tries again by itself.
    </AlertDescription>
  </Alert>
);
