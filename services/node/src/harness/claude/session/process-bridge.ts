import { PassThrough, Writable } from "node:stream";

import type {
  SpawnedProcess,
  SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";

import { sdkNull } from "../messages/index.js";

type ExitListener = (
  code: null | number,
  signal: NodeJS.Signals | null,
) => void;
type ErrorListener = (error: Error) => void;
type Listener = ErrorListener | ExitListener;
type BridgeEvent = "error" | "exit";
type Done = (error?: Error | null) => void;

/** How Maia's process manager carries the bridge's input and termination. */
export type ClaudeProcessControl = {
  readonly closeInput: () => void;
  readonly terminate: () => void;
  readonly write: (bytes: Uint8Array, done: Done) => void;
};

type Registration = { readonly listener: Listener; readonly once: boolean };

/**
 * The `SpawnedProcess` the Agent SDK drives. The SDK asks for it
 * synchronously; Maia then launches Claude through its process manager and
 * connects the two, so the SDK never starts a process itself.
 */
export class ClaudeProcessBridge implements SpawnedProcess {
  readonly stdin: Writable;
  readonly stdout = new PassThrough();
  #control: ClaudeProcessControl | undefined;
  #exitCode: null | number = sdkNull;
  #inputEnded = false;
  #killed = false;
  readonly #listeners = new Map<BridgeEvent, Registration[]>();
  #pending: { readonly bytes: Uint8Array; readonly done: Done }[] = [];
  #request: SpawnOptions | undefined;

  constructor() {
    this.stdin = new Writable({
      final: (done) => {
        this.#inputEnded = true;
        this.#control?.closeInput();
        done();
      },
      write: (chunk: Buffer, _encoding, done) => {
        const bytes = new Uint8Array(chunk);
        if (this.#control === undefined) this.#pending.push({ bytes, done });
        else this.#control.write(bytes, done);
      },
    });
  }

  get exitCode(): null | number {
    return this.#exitCode;
  }

  get killed(): boolean {
    return this.#killed;
  }

  /** The launch the SDK asked for; Maia validates it before any spawn. */
  get spawnRequest(): SpawnOptions | undefined {
    return this.#request;
  }

  capture(request: SpawnOptions): this {
    this.#request = request;
    return this;
  }

  connect(control: ClaudeProcessControl): void {
    this.#control = control;
    const pending = this.#pending;
    this.#pending = [];
    pending.forEach(({ bytes, done }) => {
      control.write(bytes, done);
    });
    if (this.#inputEnded) control.closeInput();
    if (this.#killed) control.terminate();
  }

  exited(code: null | number, signal: NodeJS.Signals | null): void {
    this.#exitCode = code;
    this.stdout.end();
    this.emit("exit", [code, signal]);
  }

  failed(error: Error): void {
    this.emit("error", [error]);
  }

  kill(): boolean {
    this.#killed = true;
    this.#control?.terminate();
    return true;
  }

  off(event: BridgeEvent, listener: Listener): void {
    this.#listeners.set(
      event,
      (this.#listeners.get(event) ?? []).filter(
        (registration) => registration.listener !== listener,
      ),
    );
  }

  on(event: BridgeEvent, listener: Listener): void {
    this.register(event, { listener, once: false });
  }

  once(event: BridgeEvent, listener: Listener): void {
    this.register(event, { listener, once: true });
  }

  private emit(event: BridgeEvent, values: readonly unknown[]): void {
    const registrations = this.#listeners.get(event) ?? [];
    this.#listeners.set(
      event,
      registrations.filter((registration) => !registration.once),
    );
    registrations.forEach(({ listener }) => {
      Reflect.apply(listener, undefined, values);
    });
  }

  private register(event: BridgeEvent, registration: Registration): void {
    this.#listeners.set(event, [
      ...(this.#listeners.get(event) ?? []),
      registration,
    ]);
  }
}
