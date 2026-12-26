import process from "node:process";

/**
 * The variables the tests see: a clean environment, as on a CI runner, so a
 * variable of the shell or agent that pushes never decides a test.
 */
const keptVariables = [
  "HOME",
  "LANG",
  "LC_ALL",
  "LOGNAME",
  "PATH",
  "SHELL",
  "TERM",
  "TMPDIR",
  "USER",
];

/** @param {string} home @returns {NodeJS.ProcessEnv} */
export const cleanEnvironment = (home) => ({
  ...Object.fromEntries(
    keptVariables.flatMap((name) =>
      process.env[name] === undefined ? [] : [[name, process.env[name]]],
    ),
  ),
  ["MAIA_HOME"]: home,
});
