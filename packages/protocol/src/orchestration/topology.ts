import {
  MAX_ORCHESTRATION_DAG_DEPTH,
  MAX_ORCHESTRATION_DEPENDENCY_EDGES,
  MAX_ORCHESTRATION_DIRECT_DEPENDENCIES,
  MAX_ORCHESTRATION_DIRECT_DEPENDENTS,
  MAX_ORCHESTRATION_OBJECTIVE_BYTES_PER_RUN,
  MAX_ORCHESTRATION_TASKS_PER_RUN,
} from "./policy.js";

/** A task as the graph check sees it: its key and the keys it depends on. */
type GraphNode = {
  readonly clientKey: string;
  readonly dependsOn: readonly string[];
};

type OrchestrationGraphTaskProjection = GraphNode & {
  readonly objective: string;
};

type OrchestrationGraphProjection = {
  readonly dispatchTaskKey: string;
  readonly rootTaskKey: string;
  readonly tasks: readonly OrchestrationGraphTaskProjection[];
};

const utf8 = new TextEncoder();

type EdgeInspection = {
  readonly byKey: ReadonlyMap<string, GraphNode>;
  readonly dependentCounts: Map<string, number>;
  readonly edgeKeys: Set<string>;
};

const inspectDependency = (
  inspection: EdgeInspection,
  task: GraphNode,
  dependencyKey: string,
): void => {
  const edge = `\`${task.clientKey}\` on \`${dependencyKey}\``;
  if (dependencyKey === task.clientKey) {
    throw new TypeError(
      `The Task graph contains a self dependency: \`${task.clientKey}\`.`,
    );
  }
  if (!inspection.byKey.has(dependencyKey)) {
    throw new TypeError(
      `The Task graph contains a missing dependency: ${edge}.`,
    );
  }
  const edgeKey = `${task.clientKey}\0${dependencyKey}`;
  if (inspection.edgeKeys.has(edgeKey)) {
    throw new TypeError(`The Task graph contains a duplicate edge: ${edge}.`);
  }
  inspection.edgeKeys.add(edgeKey);
  const dependents = (inspection.dependentCounts.get(dependencyKey) ?? 0) + 1;
  if (dependents > MAX_ORCHESTRATION_DIRECT_DEPENDENTS) {
    throw new TypeError(
      `A Task has too many direct dependents: \`${dependencyKey}\`.`,
    );
  }
  inspection.dependentCounts.set(dependencyKey, dependents);
};

const inspectTaskDependencies = (
  inspection: EdgeInspection,
  task: GraphNode,
): number => {
  if (task.dependsOn.length > MAX_ORCHESTRATION_DIRECT_DEPENDENCIES) {
    throw new TypeError(
      `A Task has too many direct dependencies: \`${task.clientKey}\`.`,
    );
  }
  return task.dependsOn.reduce((count, dependencyKey) => {
    inspectDependency(inspection, task, dependencyKey);
    return count + 1;
  }, 0);
};

const validateEdges = (
  tasks: readonly GraphNode[],
  byKey: ReadonlyMap<string, GraphNode>,
): void => {
  const inspection: EdgeInspection = {
    byKey,
    dependentCounts: new Map(),
    edgeKeys: new Set(),
  };
  const edgeCount = tasks.reduce(
    (count, task) => count + inspectTaskDependencies(inspection, task),
    0,
  );
  if (edgeCount > MAX_ORCHESTRATION_DEPENDENCY_EDGES) {
    throw new TypeError("The Task graph contains too many dependency edges.");
  }
};

type TopologyInspection = {
  readonly byKey: ReadonlyMap<string, GraphNode>;
  readonly heights: Map<string, number>;
  readonly visiting: Set<string>;
};

const longestTaskHeight = (
  inspection: TopologyInspection,
  key: string,
): number => {
  if (inspection.visiting.has(key)) {
    throw new TypeError(`The Task graph contains a cycle through \`${key}\`.`);
  }
  const knownHeight = inspection.heights.get(key);
  if (knownHeight !== undefined) return knownHeight;
  const task = inspection.byKey.get(key);
  if (task === undefined) {
    throw new TypeError("The Task graph contains a missing Task.");
  }
  inspection.visiting.add(key);
  const height =
    1 +
    task.dependsOn.reduce(
      (longest, dependencyKey) =>
        Math.max(longest, longestTaskHeight(inspection, dependencyKey)),
      0,
    );
  inspection.visiting.delete(key);
  inspection.heights.set(key, height);
  return height;
};

const validateTopology = (
  graph: OrchestrationGraphProjection,
  byKey: ReadonlyMap<string, GraphNode>,
): void => {
  const inspection: TopologyInspection = {
    byKey,
    heights: new Map(),
    visiting: new Set(),
  };
  if (
    longestTaskHeight(inspection, graph.rootTaskKey) >
    MAX_ORCHESTRATION_DAG_DEPTH
  ) {
    throw new TypeError("The Task graph exceeds the maximum depth.");
  }
  if (inspection.heights.size !== graph.tasks.length) {
    throw new TypeError("Every Task must be reachable from the root Task.");
  }
};

const validateObjectiveBytes = (
  tasks: readonly OrchestrationGraphTaskProjection[],
): void => {
  const objectiveBytes = tasks.reduce(
    (total, task) => total + utf8.encode(task.objective).byteLength,
    0,
  );
  if (objectiveBytes > MAX_ORCHESTRATION_OBJECTIVE_BYTES_PER_RUN) {
    throw new TypeError("The Run objective byte total exceeds 32768 bytes.");
  }
};

/** The tasks by key; the refusal of a key given twice names it. */
const keyedTasks = <TTask extends GraphNode>(
  tasks: readonly TTask[],
): ReadonlyMap<string, TTask> =>
  tasks.reduce((byKey, task) => {
    if (byKey.has(task.clientKey))
      throw new TypeError(
        `The Task graph contains duplicate client keys: \`${task.clientKey}\`.`,
      );
    return byKey.set(task.clientKey, task);
  }, new Map<string, TTask>());

export const validateOrchestrationGraphProjection = (
  graph: OrchestrationGraphProjection,
): void => {
  if (
    graph.tasks.length === 0 ||
    graph.tasks.length > MAX_ORCHESTRATION_TASKS_PER_RUN
  ) {
    throw new TypeError("The Task graph contains an invalid Task count.");
  }
  const byKey = keyedTasks(graph.tasks);
  const root = byKey.get(graph.rootTaskKey);
  const dispatch = byKey.get(graph.dispatchTaskKey);
  if (root === undefined || dispatch === undefined) {
    throw new TypeError("The Task graph root and Dispatch Task must exist.");
  }
  if (dispatch.dependsOn.length > 0) {
    throw new TypeError("The Dispatch Task must be dependency-free.");
  }
  validateEdges(graph.tasks, byKey);
  validateTopology(graph, byKey);
  validateObjectiveBytes(graph.tasks);
};

/**
 * The graph check a Run ledger and a board plan share: unique keys, every
 * dependency a key of the set, no self or duplicate edge, at most 8 direct
 * dependencies and dependents per task and 128 edges, no cycle and a depth of
 * at most 8. A refusal names the key it found the problem at.
 */
export const validateTaskDependencyGraph = (
  tasks: readonly GraphNode[],
): void => {
  const byKey = keyedTasks(tasks);
  validateEdges(tasks, byKey);
  const inspection: TopologyInspection = {
    byKey,
    heights: new Map(),
    visiting: new Set(),
  };
  const deepest = tasks.reduce(
    (deepestHeight, task) =>
      Math.max(deepestHeight, longestTaskHeight(inspection, task.clientKey)),
    0,
  );
  if (deepest > MAX_ORCHESTRATION_DAG_DEPTH) {
    throw new TypeError("The Task graph exceeds the maximum depth.");
  }
};

/**
 * The Run ledger's graph: the same Task bounds, edges, acyclicity and depth
 * as a local-v1 graph, without its root and Dispatch Task.
 */
export const validateOrchestrationTaskSetProjection = (
  tasks: readonly OrchestrationGraphTaskProjection[],
): void => {
  if (tasks.length === 0 || tasks.length > MAX_ORCHESTRATION_TASKS_PER_RUN) {
    throw new TypeError("The Task graph contains an invalid Task count.");
  }
  validateTaskDependencyGraph(tasks);
  validateObjectiveBytes(tasks);
};

export const isValidOrchestrationTaskSetProjection = (
  tasks: readonly OrchestrationGraphTaskProjection[],
): boolean => {
  try {
    validateOrchestrationTaskSetProjection(tasks);
    return true;
  } catch {
    return false;
  }
};

export const isValidOrchestrationGraphProjection = (
  graph: OrchestrationGraphProjection,
): boolean => {
  try {
    validateOrchestrationGraphProjection(graph);
    return true;
  } catch {
    return false;
  }
};
