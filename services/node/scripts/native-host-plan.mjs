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
 * linux-x64 host when the caller supplies one. A `prebuiltPath` marks a host
 * to place, not to compile.
 * @param {Readonly<{
 *   localTarget: NativeTarget | undefined,
 *   prebuiltLinuxProcessHost: string | undefined,
 * }>} input
 * @returns {ReadonlyArray<NativeHostBuild>}
 */
export const planNativeProcessHosts = ({
  localTarget,
  prebuiltLinuxProcessHost,
}) => {
  /** @type {ReadonlyArray<NativeHostBuild>} */
  const prebuilt =
    prebuiltLinuxProcessHost === undefined
      ? []
      : [{ prebuiltPath: prebuiltLinuxProcessHost, target: "linux-x64" }];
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
