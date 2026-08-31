/**
 * React DOM 19 ships this runtime API but no declarations. Keep the narrow
 * browser hot-path surface local instead of adding a typing package to the
 * universal renderer dependency graph.
 */
declare module "react-dom" {
  export function flushSync<TValue>(callback: () => TValue): TValue;
}
