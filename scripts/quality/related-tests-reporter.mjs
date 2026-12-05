import { Transform } from "node:stream";

/**
 * A `node --test` reporter for related-tests.mjs: one JSON line per failed
 * test, `{ "file": <absolute path>, "name": <test name> }`. It skips a suite
 * whose failure comes from a failed test inside it, and names that test. A
 * file that failed outside any test appears under its own path.
 */
export default new Transform({
  transform(
    /** @type {{ type: string; data: { details?: { error?: { failureType?: string } }; file?: string; name: string } }} */ event,
    _encoding,
    callback,
  ) {
    const { details, file = "", name } = event.data;
    const failed =
      event.type === "test:fail" &&
      details?.error?.failureType !== "subtestsFailed";
    callback(undefined, failed ? `${JSON.stringify({ file, name })}\n` : "");
  },
  writableObjectMode: true,
});
