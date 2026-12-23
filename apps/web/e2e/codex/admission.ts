/**
 * TEST INFRASTRUCTURE. Reads the Node's refusal at its request slots from a
 * failed CLI run, so the sign-in helper (`node.ts`) can go again.
 */

const fieldOf = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;

/** The `--json` refusal one stream printed, if that stream holds one. */
const refusalIn = (printed: unknown): unknown => {
  if (typeof printed !== "string" || printed.trim() === "") return undefined;
  try {
    return fieldOf(JSON.parse(printed), "error");
  } catch {
    return undefined;
  }
};

/**
 * The refusal a failed CLI run printed. The CLI prints a refusal on stderr;
 * stdout is the fallback.
 */
export const printedRefusal = (error: unknown): unknown =>
  refusalIn(fieldOf(error, "stderr")) ?? refusalIn(fieldOf(error, "stdout"));

/** The CLI printed the Node's refusal at its request slots, which free within moments (D-398). */
export const heldAtAdmission = (error: unknown): boolean => {
  const refusal = printedRefusal(error);
  return (
    fieldOf(refusal, "code") === "saturated" &&
    fieldOf(refusal, "saturation") === "admission"
  );
};
