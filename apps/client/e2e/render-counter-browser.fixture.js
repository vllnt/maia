// Counts component renders for the exported client through the hook React
// DevTools uses, which a production build keeps: after each commit it walks
// the fibers that did work. A memoized component that bails out does no work
// and counts nothing. Never part of the product.
(() => {
  const PERFORMED_WORK = 1;
  const FUNCTION_COMPONENT = 0;
  const SIMPLE_MEMO_COMPONENT = 15;
  /** @type {Record<string, number>} */
  const counts = {
    approvals: 0,
    otherItems: 0,
    sidebarRows: 0,
    sidebarTrees: 0,
    turnsWithApproval: 0,
    turnsWithoutApproval: 0,
  };
  Reflect.set(globalThis, "__RENDER_COUNTS__", counts);
  /** @param {string} key */
  const count = (key) => {
    counts[key] = (counts[key] ?? 0) + 1;
  };
  /** The hook calls that need no answer. */
  const ignore = () => {
    // Nothing to do.
  };
  /** @param {unknown} value @returns {value is Record<string, unknown>} */
  const isRecord = (value) => typeof value === "object" && value !== null;
  /** @param {unknown} entry */
  const itemKind = (entry) =>
    isRecord(entry) && isRecord(entry.item) ? entry.item.kind : undefined;
  /** @param {unknown} turn */
  const holdsApproval = (turn) =>
    isRecord(turn) &&
    Array.isArray(turn.items) &&
    turn.items.some((entry) => itemKind(entry) === "approval_request");
  /** @param {Record<string, unknown>} props */
  const tally = (props) => {
    if (Array.isArray(props.nodes) && Array.isArray(props.expandedIds))
      count("sidebarTrees");
    if (typeof props.onToggle === "function" && isRecord(props.row))
      count("sidebarRows");
    const kind = itemKind(props.entry);
    if (kind === "approval_request") count("approvals");
    else if (kind !== undefined) count("otherItems");
    if (isRecord(props.turn) && Array.isArray(props.turn.items)) {
      count(
        holdsApproval(props.turn)
          ? "turnsWithApproval"
          : "turnsWithoutApproval",
      );
    }
  };
  /** @param {unknown} fiber */
  const renderedIn = (fiber) => {
    if (!isRecord(fiber)) return;
    const { alternate, child, flags, memoizedProps, sibling, tag } = fiber;
    renderedIn(sibling);
    // A fiber that keeps the previous children bailed out below itself.
    if (isRecord(alternate) && alternate.child === child) return;
    renderedIn(child);
    const rendered = typeof flags === "number" && (flags & PERFORMED_WORK) > 0;
    const isFunction =
      tag === FUNCTION_COMPONENT || tag === SIMPLE_MEMO_COMPONENT;
    if (rendered && isFunction && isRecord(memoizedProps)) tally(memoizedProps);
  };
  Reflect.set(globalThis, "__REACT_DEVTOOLS_GLOBAL_HOOK__", {
    checkDCE: ignore,
    inject: () => 1,
    onCommitFiberRoot: (
      /** @type {number} */ _id,
      /** @type {unknown} */ root,
    ) => {
      if (isRecord(root)) renderedIn(root.current);
    },
    onCommitFiberUnmount: ignore,
    onPostCommitFiberRoot: ignore,
    renderers: new Map(),
    supportsFiber: true,
  });
})();
