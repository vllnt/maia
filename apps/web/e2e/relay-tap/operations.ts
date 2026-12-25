/** A Node operation the page sent and the HTTP status it got back. */
export type AnsweredOperation = {
  /** The request body: an envelope whose payload names the method. */
  readonly body: unknown;
  readonly status: number;
};

const fieldOf = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null && key in value
    ? (value as Record<string, unknown>)[key]
    : undefined;

export const methodOf = (body: unknown): string => {
  const method = fieldOf(fieldOf(body, "payload"), "method");
  return method === undefined ? "unknown" : String(method);
};

/** The method and command id that name one write and every retry of it. */
const commandOf = (body: unknown): string | undefined => {
  const commandId = fieldOf(
    fieldOf(fieldOf(body, "payload"), "parameters"),
    "commandId",
  );
  return typeof commandId === "string"
    ? `${methodOf(body)} ${commandId}`
    : undefined;
};

/** A write the Node refused because the revision moved under it (409). */
const CONFLICT = 409;

/**
 * The Node operations a page called that failed, as "<method> <status>", so
 * a failing check names the operation as well as the address. A write the
 * Node refused at a stale revision (409) leaves the list once the page's own
 * retry of the same command succeeds: the page reads the revision again and
 * sends once more by design, so the person never sees the refusal; it moves
 * to `recovered`. Every other failure stays, retried or not.
 */
export const failedOperationLog = () => {
  const failed: string[] = [];
  const recovered: string[] = [];
  const conflicts = new Map<string, string>();
  const note = ({ body, status }: AnsweredOperation) => {
    const command = commandOf(body);
    if (status >= 200 && status < 300) {
      const refused =
        command === undefined ? undefined : conflicts.get(command);
      if (refused !== undefined) {
        failed.splice(failed.indexOf(refused), 1);
        recovered.push(refused);
      }
      if (command !== undefined) conflicts.delete(command);
      return;
    }
    const entry = `${methodOf(body)} ${String(status)}`;
    failed.push(entry);
    if (status === CONFLICT && command !== undefined)
      conflicts.set(command, entry);
  };
  return { failed, note, recovered };
};

/** The line the browser logs for every operation the Node answers with 409. */
const LOGGED_CONFLICT =
  /^Failed to load resource: the server responded with a status of 409 .*\/panel\/api\/operations\)$/u;

/**
 * The console errors less the browser's line for each refusal the page
 * recovered (`failedOperationLog`): one line per recovered refusal, so an
 * unrecovered 409 and every other error stay.
 */
export const errorsBeyondRecovered = (
  errors: readonly string[],
  recovered: readonly string[],
) => {
  let forgiven = recovered.length;
  return errors.filter((error) => {
    if (forgiven === 0 || !LOGGED_CONFLICT.test(error)) return true;
    forgiven -= 1;
    return false;
  });
};
