import type { PaneSplitDirection } from "./workspace-pane-model";

export type PaneDropPlacement = "center" | PaneSplitDirection;

export type PaneDropPoint = {
  height: number;
  width: number;
  x: number;
  y: number;
};

export const paneDropPreviewPolicy = {
  edgeFraction: 0.28,
  maximumEdgePixels: 220,
  minimumEdgePixels: 72,
  toolbarHeight: 42,
} as const;

export function resolvePaneDropPlacement(
  point: PaneDropPoint,
): PaneDropPlacement {
  if (!isFiniteDropPoint(point)) return "center";
  if (point.y <= paneDropPreviewPolicy.toolbarHeight) return "center";

  const contentHeight = Math.max(
    point.height - paneDropPreviewPolicy.toolbarHeight,
    1,
  );
  const contentY = point.y - paneDropPreviewPolicy.toolbarHeight;
  const nearest = getNearestSplitCandidate(point, contentHeight, contentY);
  return nearest !== undefined && nearest.distance <= 1
    ? nearest.placement
    : "center";
}

function getNearestSplitCandidate(
  point: PaneDropPoint,
  contentHeight: number,
  contentY: number,
) {
  const { horizontalEdge, verticalEdge } = getSplitEdgeSizes(
    point.width,
    contentHeight,
  );
  const candidates: readonly {
    distance: number;
    placement: PaneSplitDirection;
  }[] = [
    { distance: point.x / horizontalEdge, placement: "left" },
    { distance: (point.width - point.x) / horizontalEdge, placement: "right" },
    { distance: contentY / verticalEdge, placement: "up" },
    { distance: (contentHeight - contentY) / verticalEdge, placement: "down" },
  ];
  return [...candidates].sort(
    (first, second) => first.distance - second.distance,
  )[0];
}

function getSplitEdgeSizes(width: number, contentHeight: number) {
  const horizontalEdge = clamp(
    width * paneDropPreviewPolicy.edgeFraction,
    paneDropPreviewPolicy.minimumEdgePixels,
    paneDropPreviewPolicy.maximumEdgePixels,
  );
  const verticalEdge = clamp(
    contentHeight * paneDropPreviewPolicy.edgeFraction,
    paneDropPreviewPolicy.minimumEdgePixels,
    paneDropPreviewPolicy.maximumEdgePixels,
  );
  return { horizontalEdge, verticalEdge };
}

function isFiniteDropPoint(point: PaneDropPoint) {
  return (
    Number.isFinite(point.height) &&
    Number.isFinite(point.width) &&
    Number.isFinite(point.x) &&
    Number.isFinite(point.y) &&
    point.height > paneDropPreviewPolicy.toolbarHeight &&
    point.width > 0 &&
    point.x >= 0 &&
    point.x <= point.width &&
    point.y >= 0 &&
    point.y <= point.height
  );
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(Math.max(value, minimum), maximum);
}
