/**
 * The directives of one section of a systemd unit file, as a map from name to
 * values.
 * @param {string} text
 * @param {string} section The section header, for example `[Timer]`.
 * @returns {Map<string, string[]>}
 */
export const sectionDirectives = (text, section) => {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
  const start = lines.indexOf(section) + 1;
  const rest = lines.slice(start);
  const end = rest.findIndex((line) => line.startsWith("["));
  const body = end === -1 ? rest : rest.slice(0, end);
  return body.reduce((directives, line) => {
    const [key = "", ...value] = line.split("=");
    return directives.set(key, [
      ...(directives.get(key) ?? []),
      value.join("="),
    ]);
  }, /** @type {Map<string, string[]>} */ (new Map()));
};
