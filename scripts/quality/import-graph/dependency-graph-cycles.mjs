/**
 * Tarjan's strongly connected components with more than one file or a self
 * edge, each sorted, in sorted order.
 * @param {ReadonlyMap<string, ReadonlyArray<string>>} graph
 * @returns {Array<Array<string>>}
 */
export const cyclicComponents = (graph) => {
  /** @type {Map<string, number>} */
  const order = new Map();
  /** @type {Map<string, number>} */
  const low = new Map();
  /** @type {Array<string>} */
  const stack = [];
  /** @type {Array<Array<string>>} */
  const found = [];
  /** @param {string} node */
  const lowOf = (node) => low.get(node) ?? 0;
  /** @param {string} node */
  const close = (node) => {
    const members = stack.splice(stack.lastIndexOf(node)).sort(compare);
    if (members.length > 1 || (graph.get(node) ?? []).includes(node))
      found.push(members);
  };
  /** @param {string} node */
  const visit = (node) => {
    order.set(node, order.size);
    low.set(node, order.size - 1);
    stack.push(node);
    (graph.get(node) ?? [])
      .filter((target) => graph.has(target))
      .forEach((target) => {
        if (!order.has(target)) visit(target);
        if (stack.includes(target))
          low.set(node, Math.min(lowOf(node), lowOf(target)));
      });
    if (lowOf(node) === order.get(node)) close(node);
  };
  [...graph.keys()].sort(compare).forEach((node) => {
    if (!order.has(node)) visit(node);
  });
  return found.sort((a, b) => compare(a[0] ?? "", b[0] ?? ""));
};

/** Locale-independent order. @param {string} left @param {string} right */
export function compare(left, right) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}
