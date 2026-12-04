"use client";

import { Effect, Option } from "effect";

import {
  type CommandState,
  type HostPage,
  useCommand,
  useHost,
} from "../../host";
import type {
  AddedProject,
  AddState,
  ProjectAdd,
} from "../../preview-shell/new-project";

import { addProject } from "./commands";

/** The command's state as the sheet shows it. */
const addStateOf = (state: CommandState<AddedProject>): AddState => {
  if (state.status === "running") return { status: "adding" };
  if (state.status === "failed")
    return {
      ...(state.detail === undefined ? {} : { detail: state.detail }),
      status: "failed",
      text: state.text,
    };
  return { status: "idle" };
};

/** The host's folder chooser in the sheet's terms: a chosen folder, or the refusal's words; a cancel says nothing. */
const chooserOf = (
  page: HostPage,
): Pick<ProjectAdd, "pickFolder"> | undefined => {
  const { pickFolder, runtime } = page;
  if (pickFolder === undefined) return undefined;
  return {
    pickFolder: (onPicked, onFailed) => {
      runtime.runFork(
        pickFolder.pipe(
          Effect.match({
            onFailure: ({ text }) => {
              onFailed(text);
            },
            onSuccess: (chosen) => {
              if (Option.isSome(chosen)) onPicked(chosen.value);
            },
          }),
        ),
      );
    },
  };
};

/**
 * Adds a Project through the Node: `project.register` with the folder and
 * the name, then the new Project and the Workspace that holds it. The host's folder chooser comes with
 * it where the page reaches the Node on the host's own machine, and the
 * sheet names the Node's machine where the host knows it.
 */
export const useLiveProjectAdd = (): ProjectAdd => {
  const page = useHost();
  const { reset, run, state } = useCommand<AddedProject>();
  const machine = page.nodes?.current.label;
  return {
    add: (draft, onAdded) => {
      run(addProject(draft), onAdded);
    },
    ...(machine === undefined ? {} : { machine }),
    ...chooserOf(page),
    reset,
    state: addStateOf(state),
  };
};
