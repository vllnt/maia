"use client";

import { useState } from "react";

import { pathOf, type PreviewStore, railRouteOf } from "../../frame";
import { useNavigate } from "../../navigation";
import { NewProjectSheet } from "../../new-project";
import { workspaceIdOf } from "../use-frame";

/**
 * The rail's "New Project": `handleOpen` shows the New Project sheet. Once the
 * Node adds the Project, the frame reads the Node again and opens the
 * Project in the Workspace that holds it (the Node gives a new Project its
 * own), whose sidebar lists it.
 */
export const useRailNewProject = (store: PreviewStore) => {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const shown = workspaceIdOf(store.route, store.data);
  const sheet = open ? (
    <NewProjectSheet
      onAdded={({ projectId, workspaceId }) => {
        store.reload?.();
        navigate(
          pathOf(
            railRouteOf(workspaceId ?? shown, { kind: "project", projectId }),
          ),
        );
      }}
      onOpenChange={setOpen}
      open
    />
  ) : null;
  return {
    handleOpen: () => {
      setOpen(true);
    },
    sheet,
  };
};
