"use client";

import { Effect, Option } from "effect";

import {
  type CommandState,
  type HostPage,
  type Loaded,
  useCommand,
  useFollowed,
  useHost,
} from "../../host";
import type {
  AddedMany,
  AddedProject,
  AddState,
  Found,
  ProjectAdd,
  ProjectFind,
} from "../../preview-shell/new-project";

import { addProject, addProjects, discoverRepositories } from "./commands";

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

/** The discovery read as the list shows it: a Node that cannot look (an older one, or a refusal) shows nothing. */
const foundOf = (
  state: Loaded<
    Effect.Success<typeof discoverRepositories>,
    Effect.Error<typeof discoverRepositories>
  >,
): Found => {
  if (state.status === "loading") return { status: "loading" };
  if (state.status === "failed") return { status: "none" };
  const { limited, repositories } = state.value;
  return { limited, repositories, status: "ready" };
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
 * Adds Projects through the Node: `project.register` with the folder and
 * the name, then the new Project and the Workspace that holds it. The
 * host's folder chooser comes with it where the page reaches the Node on
 * the host's own machine, and the sheet names the Node's machine where the
 * host knows it.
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

/**
 * The repositories the Node finds on its machine (`project.discover`),
 * read once per use, and the press that adds the picked ones one by one;
 * the list reads the Node again once they are in.
 */
export const useLiveProjectFind = (): ProjectFind => {
  const machine = useHost().nodes?.current.label;
  const { run } = useCommand<AddedMany>();
  const discovered = useFollowed(discoverRepositories, "offline");
  return {
    addMany: (drafts, onDone) => {
      run(addProjects(drafts), (result) => {
        discovered.refresh();
        onDone(result);
      });
    },
    found: foundOf(discovered.state),
    ...(machine === undefined ? {} : { machine }),
  };
};
