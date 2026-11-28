/**
 * The parent claims the supervised resume path made and has not released,
 * each with the Session it resumes (D-236, D-336). Admission goes by
 * identity: a copy, a cast or a claim built by hand is not in here, so the
 * request boundary lets none of them leave.
 */
const admitted = new WeakMap<object, string>();

/** What the boundary answers a `session.resume` whose parent claim the supervised path did not make. */
export const UNSUPERVISED_RESUME_CLAIM =
  "A session.resume carries a parent claim that resumeSupervised did not make for it.";

/** Admits `claim` for one resume of `sessionId`; the supervised resume path alone gets here. */
export const admitResumeClaim = (claim: object, sessionId: string): void => {
  admitted.set(claim, sessionId);
};

/** Ends a claim's admission once its resume has left or failed. */
export const releaseResumeClaim = (claim: object): void => {
  admitted.delete(claim);
};

const fieldOf = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;

/**
 * Whether a request may leave: any request but a `session.resume` that
 * carries a parent claim, and that one when the claim the caller handed
 * over is the same object admitted for its Session. `sent` is the validated
 * payload, which decides what the request is; `handed` is the caller's own,
 * which holds the claim's identity.
 */
export const resumeClaimAdmitted = (
  sent: unknown,
  handed: unknown,
): boolean => {
  const parameters = fieldOf(sent, "parameters");
  if (
    fieldOf(sent, "method") !== "session.resume" ||
    fieldOf(parameters, "parent") === undefined
  )
    return true;
  const claim = fieldOf(fieldOf(handed, "parameters"), "parent");
  return (
    typeof claim === "object" &&
    claim !== null &&
    admitted.get(claim) === fieldOf(parameters, "sessionId")
  );
};
