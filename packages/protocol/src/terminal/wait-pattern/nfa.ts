import type { Expr, Predicate } from "./parser.js";
import { MAX_COMPILE_STEPS, MAX_NFA_STATES } from "./policy.js";

type Node =
  | {
      readonly kind: "anchor";
      readonly out: number;
      readonly side: "end" | "start";
    }
  | { readonly kind: "match" }
  | { readonly kind: "pred"; readonly out: number; readonly test: Predicate }
  | { readonly kind: "split"; readonly outA: number; readonly outB: number };

export type Compiler = { readonly nodes: Node[]; steps: number };

const tickCompiler = (compiler: Compiler): boolean => {
  compiler.steps += 1;
  return compiler.steps <= MAX_COMPILE_STEPS;
};

const pushNode = (compiler: Compiler, node: Node): number | undefined => {
  if (!tickCompiler(compiler) || compiler.nodes.length >= MAX_NFA_STATES)
    return;
  compiler.nodes.push(node);
  return compiler.nodes.length - 1;
};

const lowerTail = (
  expr: Extract<Expr, { readonly kind: "rep" }>,
  next: number,
  compiler: Compiler,
): number | undefined => {
  if (expr.maximum === undefined) {
    const split = pushNode(compiler, { kind: "match" });
    if (split === undefined) return;
    const body = lowerExpr(expr.body, split, compiler);
    if (body === undefined) return;
    compiler.nodes[split] = { kind: "split", outA: body, outB: next };
    return split;
  }
  return Array.from({ length: expr.maximum - expr.minimum }).reduce<
    number | undefined
  >((current) => {
    if (current === undefined || !tickCompiler(compiler)) return;
    const body = lowerExpr(expr.body, current, compiler);
    return body === undefined
      ? undefined
      : pushNode(compiler, { kind: "split", outA: body, outB: next });
  }, next);
};

const lowerRepeated = (
  expr: Extract<Expr, { readonly kind: "rep" }>,
  next: number,
  compiler: Compiler,
): number | undefined => {
  if (expr.body.empty) return next;
  const tail = lowerTail(expr, next, compiler);
  return Array.from({ length: expr.minimum }).reduce<number | undefined>(
    (current) =>
      current === undefined || !tickCompiler(compiler)
        ? undefined
        : lowerExpr(expr.body, current, compiler),
    tail,
  );
};

const lowerAlternation = (
  items: readonly Expr[],
  next: number,
  compiler: Compiler,
): number | undefined => {
  const entries = items.reduce<readonly number[] | undefined>(
    (collected, item) => {
      if (collected === undefined) return;
      const entry = lowerExpr(item, next, compiler);
      return entry === undefined ? undefined : [...collected, entry];
    },
    [],
  );
  if (entries === undefined || entries.length === 0) return;
  return entries
    .slice(0, -1)
    .reduceRight<number | undefined>(
      (right, left) =>
        right === undefined
          ? undefined
          : pushNode(compiler, { kind: "split", outA: left, outB: right }),
      entries.at(-1),
    );
};

export const lowerExpr = (
  expr: Expr,
  next: number,
  compiler: Compiler,
): number | undefined => {
  if (!tickCompiler(compiler)) return;
  if (expr.kind === "pred")
    return pushNode(compiler, { kind: "pred", out: next, test: expr.test });
  if (expr.kind === "anchor")
    return pushNode(compiler, { kind: "anchor", out: next, side: expr.side });
  if (expr.kind === "seq")
    return expr.items.reduceRight<number | undefined>(
      (tail, item) =>
        tail === undefined ? undefined : lowerExpr(item, tail, compiler),
      next,
    );
  if (expr.kind === "alt") return lowerAlternation(expr.items, next, compiler);
  return lowerRepeated(expr, next, compiler);
};

type StepContext = {
  atEnd: boolean;
  atStart: boolean;
  matched: boolean;
  readonly nodes: readonly Node[];
  readonly out: number[];
  readonly seen: Int32Array;
  stamp: number;
};

const addState = (context: StepContext, stateId: number): void => {
  if (context.seen[stateId] === context.stamp) return;
  context.seen[stateId] = context.stamp;
  const node = context.nodes[stateId];
  if (node === undefined) return;
  if (node.kind === "match") {
    context.matched = true;
    return;
  }
  if (node.kind === "split") {
    addState(context, node.outA);
    addState(context, node.outB);
    return;
  }
  if (node.kind === "anchor") {
    if (
      (node.side === "start" && context.atStart) ||
      (node.side === "end" && context.atEnd)
    )
      addState(context, node.out);
    return;
  }
  context.out.push(stateId);
};

const stepCharacter = (
  context: StepContext,
  start: number,
  character: string,
): boolean => {
  const previous = context.out.splice(0);
  context.stamp += 1;
  context.atStart = false;
  previous.forEach((stateId) => {
    const node = context.nodes[stateId];
    if (node?.kind === "pred" && node.test(character))
      addState(context, node.out);
  });
  addState(context, start);
  return context.matched;
};

export const runNfa = (
  nodes: readonly Node[],
  start: number,
  text: string,
): boolean => {
  const characters = [...text[Symbol.iterator]()];
  const context: StepContext = {
    atEnd: characters.length === 0,
    atStart: true,
    matched: false,
    nodes,
    out: [],
    seen: new Int32Array(nodes.length),
    stamp: 1,
  };
  addState(context, start);
  if (context.matched) return true;
  return characters.some((character, index) => {
    context.atEnd = index + 1 === characters.length;
    return stepCharacter(context, start, character);
  });
};
