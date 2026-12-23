import { describe, expect, it } from "vitest";

import {
  BOARD_KERNEL_METHODS,
  boardActorOf,
  type BoardCaller,
  boardCommandIdentity,
  type BoardCommandRequest,
  type BoardRequest,
  type BoardTaskChangeRequest,
  type BoardThreadRequest,
  claimTokenDigest,
  isBoardDelegateRequest,
  isBoardKernelRequest,
  isBoardManageRequest,
  isBoardReadRequest,
  isBoardRequest,
  isBoardThreadReadRequest,
  isBoardThreadRequest,
} from "./contract.js";

const person: BoardCaller = {
  actorId: "actor_person",
  principal: { id: "actor_person", kind: "person" },
};
const worker: BoardCaller = {
  ...person,
  actorId: "actor_session_01",
  session: {
    agent: "worker",
    sessionId: "session_01",
    workspaceId: "workspace_01",
  },
};

/** `boardActorOf` takes `undefined` when the request names no agent. */
const absent: readonly (string | undefined)[] = [undefined];

const create = (text = "Do the work.") =>
  ({
    method: "board.task.create",
    parameters: {
      commandId: "command_01",
      path: "dev",
      text,
      workspaceId: "workspace_01",
    },
  }) satisfies BoardTaskChangeRequest;
const assign = {
  method: "board.task.assign",
  parameters: {
    assignee: `agent_${"a".repeat(32)}`,
    commandId: "command_02",
    expectedRevision: "1",
    taskId: "task_01",
  },
} satisfies BoardTaskChangeRequest;
const cancel = {
  method: "board.task.cancel",
  parameters: {
    commandId: "command_03",
    expectedRevision: "1",
    taskId: "task_01",
  },
} satisfies BoardTaskChangeRequest;
const list = {
  method: "board.task.list",
  parameters: { workspaceId: "workspace_01" },
} satisfies BoardRequest;
const show = {
  method: "board.task.show",
  parameters: { taskId: "task_01" },
} satisfies BoardRequest;
const threadShow = {
  method: "board.thread.show",
  parameters: { threadId: "task_01" },
} satisfies BoardThreadRequest;
const post = {
  method: "board.message.post",
  parameters: {
    commandId: "command_04",
    path: "dev",
    text: "Plan the release.",
    workspaceId: "workspace_01",
  },
} satisfies BoardThreadRequest;

describe("the board request guards", () => {
  it("recognizes board methods and refuses every other method", () => {
    expect(isBoardRequest(create())).toBe(true);
    expect(isBoardRequest(threadShow)).toBe(true);
    expect(
      isBoardRequest({ method: "inbox.list", parameters: { limit: 10 } }),
    ).toBe(false);
  });

  it("splits task requests from message and thread requests", () => {
    expect(isBoardThreadRequest(create())).toBe(false);
    expect(isBoardThreadRequest(list)).toBe(false);
    expect(isBoardThreadRequest(post)).toBe(true);
    expect(isBoardThreadRequest(threadShow)).toBe(true);
  });

  it("separates thread reads from thread changes", () => {
    expect(isBoardThreadReadRequest(threadShow)).toBe(true);
    expect(isBoardThreadReadRequest(post)).toBe(false);
  });

  it("separates task reads from task changes", () => {
    expect(isBoardReadRequest(list)).toBe(true);
    expect(isBoardReadRequest(show)).toBe(true);
    expect(isBoardReadRequest(create())).toBe(false);
    expect(isBoardReadRequest(threadShow)).toBe(false);
  });

  it("names the owner's changes apart from the task mutations", () => {
    expect(isBoardManageRequest(assign)).toBe(true);
    expect(isBoardManageRequest(cancel)).toBe(false);
    expect(isBoardManageRequest(create())).toBe(false);
  });

  it("names no delegation among reads, changes and thread requests", () => {
    const requests = [create(), assign, cancel, list, show, post];
    expect(requests.map((request) => isBoardDelegateRequest(request))).toEqual(
      requests.map(() => false),
    );
  });

  it("runs exactly the kernel methods the list names", () => {
    expect([...BOARD_KERNEL_METHODS].sort()).toEqual([
      "board.task.assign",
      "board.task.cancel",
      "board.task.create",
      "board.task.needs.replace",
      "board.task.reopen",
      "board.task.update",
    ]);
    expect(isBoardKernelRequest(create())).toBe(true);
    expect(isBoardKernelRequest(assign)).toBe(true);
    expect(isBoardKernelRequest(list)).toBe(false);
    expect(isBoardKernelRequest(post)).toBe(false);
  });
});

describe("boardActorOf", () => {
  it("is the principal when no agent acts", () => {
    expect(boardActorOf(person, absent[0])).toEqual(person.principal);
  });

  it("names the agent that acts for the principal", () => {
    expect(boardActorOf(person, "reviewer")).toEqual({
      agent: "reviewer",
      kind: "session",
      via: person.principal,
    });
  });

  it("names the calling Session, with its own agent unless the request names one", () => {
    expect(boardActorOf(worker, absent[0])).toEqual({
      agent: "worker",
      kind: "session",
      sessionId: "session_01",
      via: person.principal,
    });
    expect(boardActorOf(worker, "reviewer")).toEqual({
      agent: "reviewer",
      kind: "session",
      sessionId: "session_01",
      via: person.principal,
    });
  });
});

describe("boardCommandIdentity", () => {
  it("binds the command id, the actor and the method", () => {
    expect(boardCommandIdentity(person, create())).toMatchObject({
      actorId: "actor_person",
      commandId: "command_01",
      method: "board.task.create",
    });
  });

  it("gives a retry the same digest, whatever order the parameters come in", () => {
    const reordered: BoardCommandRequest = {
      method: "board.task.create",
      parameters: {
        commandId: "command_01",
        path: "dev",
        text: "Do the work.",
        workspaceId: "workspace_01",
      },
    };
    const digest = boardCommandIdentity(person, create()).requestDigest;
    expect(digest).toMatch(/^[0-9a-f]{64}$/u);
    expect(boardCommandIdentity(person, reordered).requestDigest).toBe(digest);
  });

  it("gives a reused command id a different digest for each changed input", () => {
    const digest = boardCommandIdentity(person, create()).requestDigest;
    const others = [
      boardCommandIdentity(person, create("Do other work.")),
      boardCommandIdentity(worker, create()),
      boardCommandIdentity({ ...person, actorId: "actor_other" }, create()),
      boardCommandIdentity(person, {
        method: "board.task.create",
        parameters: { ...create().parameters, path: "ops" },
      }),
    ].map((identity) => identity.requestDigest);
    expect(new Set([digest, ...others]).size).toBe(others.length + 1);
  });
});

describe("claimTokenDigest", () => {
  it("is the SHA-256 of the token in hex", () => {
    expect(claimTokenDigest("claim-token")).toBe(
      "abfc1de71d4684842800719f5d6407b1e0ef7965ad4473a1cd8632462eec1b8c",
    );
  });

  it("differs for a different token", () => {
    expect(claimTokenDigest("claim-token")).not.toBe(
      claimTokenDigest("claim-token "),
    );
  });
});
