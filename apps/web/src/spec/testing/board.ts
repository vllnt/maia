import type { UI_SPEC_CATALOG } from "@maiaos/protocol";

type Lane = (typeof UI_SPEC_CATALOG.components.TaskLane.props.lane)[number];

/** One lane element: the lane's props and one action. */
export const laneElement = (lane: Lane) =>
  ({
    actions: ["board.task.update"],
    children: [],
    props: { lane },
    type: "TaskLane",
  }) as const;

/** The whole Tasks board spec: the Board extension's own view. */
export { default as BOARD_SPEC } from "@maiaos/extensions/maia/board/views/board.json";
