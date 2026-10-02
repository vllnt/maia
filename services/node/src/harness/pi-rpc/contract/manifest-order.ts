/**
 * Canonical Pi RPC manifests use JavaScript's locale-independent UTF-16 code
 * unit order. This is stable across hosts and matches raw persisted string
 * comparison.
 */
export const comparePiRpcManifestRelativePaths = (
  left: string,
  right: string,
): number => {
  if (left === right) return 0;
  return left < right ? -1 : 1;
};
