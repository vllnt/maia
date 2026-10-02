import type { SessionStreamRecord } from "@maiaos/protocol";

type Phase = "completed" | "open";

type OrderingState = {
  readonly items: Map<string, Phase>;
  previous: number;
  readonly turns: Map<string, Phase>;
  readonly violations: string[];
};

const checkItem = (state: OrderingState, record: SessionStreamRecord) => {
  if (!("itemId" in record)) return;
  const label = `${String(record.sequence)} ${record.type} ${record.itemId}`;
  if (state.turns.get(record.turnId) !== "open")
    state.violations.push(`${label}: outside an open turn`);
  const phase = state.items.get(record.itemId);
  if (phase === "completed")
    state.violations.push(`${label}: after completion`);
  if (record.type === "item.started" && phase !== undefined)
    state.violations.push(`${label}: started twice`);
  if (record.type === "item.delta" && phase !== "open")
    state.violations.push(`${label}: delta before start`);
  state.items.set(
    record.itemId,
    record.type === "item.completed" ? "completed" : "open",
  );
};

const checkTurn = (state: OrderingState, record: SessionStreamRecord) => {
  const label = `${String(record.sequence)} ${record.type} ${record.turnId}`;
  const phase = state.turns.get(record.turnId);
  if (record.type === "turn.started") {
    if (phase !== undefined) state.violations.push(`${label}: started twice`);
    state.turns.set(record.turnId, "open");
  }
  if (record.type === "turn.completed") {
    if (phase !== "open") state.violations.push(`${label}: not open`);
    state.turns.set(record.turnId, "completed");
  }
};

/**
 * The ordering every harness adapter must produce: strictly increasing owner
 * sequences, items inside an open turn, each item started before its deltas
 * and completed once, and every turn completed once. Returns the violations.
 */
export const sessionStreamOrderingViolations = (
  records: readonly SessionStreamRecord[],
): readonly string[] => {
  const state: OrderingState = {
    items: new Map(),
    previous: 0,
    turns: new Map(),
    violations: [],
  };
  records.forEach((record) => {
    if (record.sequence <= state.previous)
      state.violations.push(`${String(record.sequence)}: out of order`);
    state.previous = record.sequence;
    checkTurn(state, record);
    checkItem(state, record);
  });
  state.turns.forEach((phase, turnId) => {
    if (phase === "open") state.violations.push(`${turnId}: never completed`);
  });
  return state.violations;
};
