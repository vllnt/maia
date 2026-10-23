/** The value at a path of keys, or undefined. @param {unknown} value @param {ReadonlyArray<string>} keys */
export const pick = (value, ...keys) =>
  keys.reduce(
    (current, key) =>
      typeof current === "object" && current !== null
        ? /** @type {unknown} */ (Reflect.get(current, key))
        : undefined,
    value,
  );

/** The string, or undefined for any other value. @param {unknown} value */
export const text = (value) => (typeof value === "string" ? value : undefined);

/** @param {string} source @returns {unknown} */
export const parseJson = (source) => {
  try {
    return JSON.parse(source);
  } catch {
    return;
  }
};
