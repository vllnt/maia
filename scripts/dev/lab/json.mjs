/** The value at a path of keys, or undefined. @param {unknown} value @param {ReadonlyArray<string>} keys */
export const pick = (value, ...keys) =>
  keys.reduce(
    (current, key) =>
      typeof current === "object" && current !== null
        ? /** @type {unknown} */ (Reflect.get(current, key))
        : undefined,
    value,
  );

/** @param {string} text @returns {unknown} */
export const parseJson = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return;
  }
};
