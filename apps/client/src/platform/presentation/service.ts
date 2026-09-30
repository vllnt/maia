import {
  unavailableNodeChangesLayer,
  unavailablePresentationLayer,
} from "@maiaos/client-core/presentation";

export const createPlatformPresentationLayer = () =>
  unavailablePresentationLayer;

export const createPlatformNodeChangesLayer = () => unavailableNodeChangesLayer;
