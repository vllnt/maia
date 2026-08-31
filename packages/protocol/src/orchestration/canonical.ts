import type {
  OrchestrationRunCreateParameters,
  OrchestrationTaskGraph,
} from "./contract.js";
import {
  MAX_ORCHESTRATION_GRAPH_JSON_BYTES,
  MAX_ORCHESTRATION_RUN_CREATE_PARAMETERS_BYTES,
} from "./policy.js";
import { validateOrchestrationGraphProjection } from "./topology.js";

const utf8 = new TextEncoder();

const taskGraphValue = (graph: OrchestrationTaskGraph) => ({
  dispatchTaskKey: graph.dispatchTaskKey,
  rootTaskKey: graph.rootTaskKey,
  tasks: graph.tasks.map((task) => ({
    clientKey: task.clientKey,
    dependsOn: [...task.dependsOn],
    objective: task.objective,
  })),
});

export const canonicalOrchestrationTaskGraphJson = (
  graph: OrchestrationTaskGraph,
): string => JSON.stringify(taskGraphValue(graph));

export const canonicalOrchestrationRunCreateParametersJson = (
  parameters: OrchestrationRunCreateParameters,
): string =>
  JSON.stringify({
    commandId: parameters.commandId,
    expectedRevision: parameters.expectedRevision,
    graph: taskGraphValue(parameters.graph),
    terminalId: parameters.terminalId,
    workspaceId: parameters.workspaceId,
  });

export type OrchestrationRunCreateAdmission = {
  readonly aggregateObjectiveBytes: number;
  readonly graphJson: string;
  readonly graphJsonBytes: number;
  readonly parametersJson: string;
  readonly parametersJsonBytes: number;
};

const inspectEncodedBounds = (
  parameters: OrchestrationRunCreateParameters,
): OrchestrationRunCreateAdmission => {
  const aggregateObjectiveBytes = parameters.graph.tasks.reduce(
    (total, task) => total + utf8.encode(task.objective).byteLength,
    0,
  );
  const graphJson = canonicalOrchestrationTaskGraphJson(parameters.graph);
  const graphJsonBytes = utf8.encode(graphJson).byteLength;
  const parametersJson =
    canonicalOrchestrationRunCreateParametersJson(parameters);
  const parametersJsonBytes = utf8.encode(parametersJson).byteLength;
  const admission = {
    aggregateObjectiveBytes,
    graphJson,
    graphJsonBytes,
    parametersJson,
    parametersJsonBytes,
  };
  validateEncodedBounds(admission);
  return admission;
};

const validateEncodedBounds = (
  admission: OrchestrationRunCreateAdmission,
): void => {
  if (admission.graphJsonBytes > MAX_ORCHESTRATION_GRAPH_JSON_BYTES) {
    throw new TypeError("The canonical Task graph exceeds 49152 bytes.");
  }
  if (
    admission.parametersJsonBytes >
    MAX_ORCHESTRATION_RUN_CREATE_PARAMETERS_BYTES
  ) {
    throw new TypeError(
      "The canonical run.create parameters exceed 65536 bytes.",
    );
  }
};

export const inspectOrchestrationRunCreateAdmission = (
  parameters: OrchestrationRunCreateParameters,
): OrchestrationRunCreateAdmission => {
  validateOrchestrationGraphProjection(parameters.graph);
  return inspectEncodedBounds(parameters);
};
