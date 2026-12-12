import { UI_SPEC_CATALOG } from "@maiaos/protocol";

const LANES = UI_SPEC_CATALOG.components.TaskLane.props.lane;

/** One lane element: the lane's props and one action. */
export const laneElement = (lane: (typeof LANES)[number]) =>
  ({
    actions: ["board.task.update"],
    children: [],
    props: { lane },
    type: "TaskLane",
  }) as const;

/** A whole Tasks board spec: the board and its six lanes, in catalog order. */
export const BOARD_SPEC = {
  catalog: UI_SPEC_CATALOG.version,
  elements: {
    board: {
      actions: ["board.task.create"],
      children: LANES.map((lane) => `lane-${lane}`),
      props: {},
      query: "board.task.list",
      type: "TaskBoard",
    },
    ...Object.fromEntries(
      LANES.map((lane) => [`lane-${lane}`, laneElement(lane)]),
    ),
  },
  root: "board",
  slot: "navigation.page",
} as const;
