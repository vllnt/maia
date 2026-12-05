import { Transform } from "node:stream";

/**
 * A `node --test` reporter for related-tests.mjs: one JSON line per failed
 * test, `{ "file": <absolute path>, "name": <suite > test> }`, the name with
 * the suites around the test. It skips a suite whose failure comes from a
 * failed test inside it, and names that test. A file that failed outside
 * any test, or whose test let an error escape after it ended (a diagnostic,
 * not a failure), appears under its own path, with an empty name.
 */

/** @typedef {{ type: string; data: { details?: { error?: { failureType?: string } }; file?: string; message?: string; name?: string; nesting?: number } }} TestEvent */

const escapedError =
  /asynchronous activity after the test ended|uncaughtException|unhandledRejection/u;

/** The names of the tests running in each file, outermost first. @type {Map<string, Array<string>>} */
const running = new Map();

/** @param {TestEvent} event */
const failureLine = ({ data, type }) => {
  const { details, file = "", message = "", name = "", nesting = 0 } = data;
  const outer = (running.get(file) ?? []).slice(0, nesting);
  if (type === "test:start") running.set(file, [...outer, name]);
  if (type === "test:diagnostic" && escapedError.test(message))
    return `${JSON.stringify({ file, name: "" })}\n`;
  const failed =
    type === "test:fail" && details?.error?.failureType !== "subtestsFailed";
  return failed
    ? `${JSON.stringify({ file, name: [...outer, name].join(" > ") })}\n`
    : "";
};

export default new Transform({
  transform(/** @type {TestEvent} */ event, _encoding, callback) {
    callback(undefined, failureLine(event));
  },
  writableObjectMode: true,
});
