import {
  MAX_ORCHESTRATION_DAG_DEPTH,
  MAX_ORCHESTRATION_DEPENDENCY_EDGES,
  MAX_ORCHESTRATION_DIRECT_DEPENDENCIES,
  MAX_ORCHESTRATION_DIRECT_DEPENDENTS,
  MAX_ORCHESTRATION_OBJECTIVE_BYTES_PER_RUN,
  MAX_ORCHESTRATION_TASKS_PER_RUN,
} from "./policy.js";

type OrchestrationGraphTaskProjection = {
  readonly clientKey: string;
  readonly dependsOn: readonly string[];
  readonly objective: string;
};

type OrchestrationGraphProjection = {
  readonly dispatchTaskKey: string;
  readonly rootTaskKey: string;
  readonly tasks: readonly OrchestrationGraphTaskProjection[];
};

const utf8 = new TextEncoder();

type EdgeInspection = {
  readonly byKey: ReadonlyMap<string, OrchestrationGraphTaskProjection>;
  readonly dependentCounts: Map<string, number>;
  readonly edgeKeys: Set<string>;
};

const inspectDependency = (
  inspection: EdgeInspection,
  task: OrchestrationGraphTaskProjection,
  dependencyKey: string,
): void => {
  if (dependencyKey === task.clientKey) {
    throw new TypeError("The Task graph contains a self dependency.");
  }
  if (!inspection.byKey.has(dependencyKey)) {
    throw new TypeError("The Task graph contains a missing dependency.");
  }
  const edgeKey = `${task.clientKey}\0${dependencyKey}`;
  if (inspection.edgeKeys.has(edgeKey)) {
    throw new TypeError("The Task graph contains a duplicate edge.");
  }
  inspection.edgeKeys.add(edgeKey);
  const dependents = (inspection.dependentCounts.get(dependencyKey) ?? 0) + 1;
  if (dependents > MAX_ORCHESTRATION_DIRECT_DEPENDENTS) {
    throw new TypeError("A Task has too many direct dependents.");
  }
  inspection.dependentCounts.set(dependencyKey, dependents);
};

const inspectTaskDependencies = (
  inspection: EdgeInspection,
  task: OrchestrationGraphTaskProjection,
): number => {
  if (task.dependsOn.length > MAX_ORCHESTRATION_DIRECT_DEPENDENCIES) {
    throw new TypeError("A Task has too many direct dependencies.");
  }
  return task.dependsOn.reduce((count, dependencyKey) => {
    inspectDependency(inspection, task, dependencyKey);
    return count + 1;
  }, 0);
};

const validateEdges = (
  graph: OrchestrationGraphProjection,
  byKey: ReadonlyMap<string, OrchestrationGraphTaskProjection>,
): void => {
  const inspection: EdgeInspection = {
    byKey,
    dependentCounts: new Map(),
    edgeKeys: new Set(),
  };
  const edgeCount = graph.tasks.reduce(
    (count, task) => count + inspectTaskDependencies(inspection, task),
    0,
  );
  if (edgeCount > MAX_ORCHESTRATION_DEPENDENCY_EDGES) {
    throw new TypeError("The Task graph contains too many dependency edges.");
  }
};

type TopologyInspection = {
  readonly byKey: ReadonlyMap<string, OrchestrationGraphTaskProjection>;
  readonly heights: Map<string, number>;
  readonly visiting: Set<string>;
};

const longestTaskHeight = (
  inspection: TopologyInspection,
  key: string,
): number => {
  if (inspection.visiting.has(key)) {
    throw new TypeError("The Task graph contains a cycle.");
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
  byKey: ReadonlyMap<string, OrchestrationGraphTaskProjection>,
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

const validateObjectiveBytes = (graph: OrchestrationGraphProjection): void => {
  const objectiveBytes = graph.tasks.reduce(
    (total, task) => total + utf8.encode(task.objective).byteLength,
    0,
  );
  if (objectiveBytes > MAX_ORCHESTRATION_OBJECTIVE_BYTES_PER_RUN) {
    throw new TypeError("The Run objective byte total exceeds 32768 bytes.");
  }
};

export const validateOrchestrationGraphProjection = (
  graph: OrchestrationGraphProjection,
): void => {
  if (
    graph.tasks.length === 0 ||
    graph.tasks.length > MAX_ORCHESTRATION_TASKS_PER_RUN
  ) {
    throw new TypeError("The Task graph contains an invalid Task count.");
  }
  const byKey = new Map(graph.tasks.map((task) => [task.clientKey, task]));
  if (byKey.size !== graph.tasks.length) {
    throw new TypeError("The Task graph contains duplicate client keys.");
  }
  const root = byKey.get(graph.rootTaskKey);
  const dispatch = byKey.get(graph.dispatchTaskKey);
  if (root === undefined || dispatch === undefined) {
    throw new TypeError("The Task graph root and Dispatch Task must exist.");
  }
  if (dispatch.dependsOn.length > 0) {
    throw new TypeError("The Dispatch Task must be dependency-free.");
  }
  validateEdges(graph, byKey);
  validateTopology(graph, byKey);
  validateObjectiveBytes(graph);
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
  const byKey = new Map(tasks.map((task) => [task.clientKey, task]));
  if (byKey.size !== tasks.length) {
    throw new TypeError("The Task graph contains duplicate client keys.");
  }
  const graph = { dispatchTaskKey: "", rootTaskKey: "", tasks };
  validateEdges(graph, byKey);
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
  validateObjectiveBytes(graph);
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
