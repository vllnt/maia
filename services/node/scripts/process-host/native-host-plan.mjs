/**
 * @typedef {"darwin-arm64" | "linux-x64" | "win32-x64"} NativeTarget
 * @typedef {Readonly<{
 *   prebuiltPath: string | undefined,
 *   target: NativeTarget,
 * }>} NativeHostBuild
 */

/**
 * The process hosts one build bundles, sorted by target: the host this machine
 * compiles, unless a prebuilt host covers its target, and the prebuilt
 * darwin-arm64 and linux-x64 hosts when the caller supplies them. A
 * `prebuiltPath` marks a host to place, not to compile. An empty path is no
 * path: a workflow sets the variable to an empty string when no job built the
 * host.
 * @param {Readonly<{
 *   localTarget: NativeTarget | undefined,
 *   prebuiltDarwinProcessHost?: string | undefined,
 *   prebuiltLinuxProcessHost: string | undefined,
 * }>} input
 * @returns {ReadonlyArray<NativeHostBuild>}
 */
export const planNativeProcessHosts = ({
  localTarget,
  prebuiltDarwinProcessHost,
  prebuiltLinuxProcessHost,
}) => {
  const offered = /** @type {ReadonlyArray<NativeHostBuild>} */ ([
    { prebuiltPath: prebuiltDarwinProcessHost, target: "darwin-arm64" },
    { prebuiltPath: prebuiltLinuxProcessHost, target: "linux-x64" },
  ]);
  const prebuilt = offered.filter(
    ({ prebuiltPath }) => prebuiltPath !== undefined && prebuiltPath !== "",
  );
  /** @type {ReadonlyArray<NativeHostBuild>} */
  const local =
    localTarget === undefined ||
    prebuilt.some(({ target }) => target === localTarget)
      ? []
      : [{ prebuiltPath: undefined, target: localTarget }];
  return [...local, ...prebuilt].toSorted((left, right) =>
    left.target.localeCompare(right.target),
  );
};
