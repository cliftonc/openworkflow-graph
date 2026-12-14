import type { StepApi } from "./types.js";

/** A host's workflow context: steps behind an interface. */
export interface HostCtx {
  /** @openworkflow-step kind=agent name=0 */
  agent(phase: string, prompt: string): Promise<string>;
  /** @openworkflow-step kind=bash name=0 */
  bash(name: string, command: string): Promise<number>;
  /** Recorded with a prefix: `notify("ops")` is the step `notify:ops`. */
  /** @openworkflow-step kind=notify name=0 recorded="notify:{name}" */
  notify(channel: string, text: string): Promise<void>;
  /** A step whose body runs host steps of its own. */
  /** @openworkflow-step kind=phase name=0 fn=1 */
  phase<T>(name: string, body: () => Promise<T>): Promise<T>;
  /** Runs `fn` once per item, at most `max` at a time. */
  /** @openworkflow-parallel items=0 fn=2 */
  parallel<T, R>(
    items: readonly T[],
    options: { max: number },
    fn: (item: T) => Promise<R>,
  ): Promise<R[]>;
  /** A fixed recorded name. */
  /** @openworkflow-step kind=checkpoint recorded=checkpoint */
  checkpoint(): Promise<void>;
  /** A wrapper whose callback isn't tagged with fn=. */
  /** @openworkflow-step kind=retry name=0 */
  retry(name: string, body: () => Promise<void>): Promise<void>;
  /** Not a step itself: runs `body` once, in place, with a session. */
  /** @openworkflow-inline fn=2 */
  session<T>(
    name: string,
    options: { model: string },
    body: (s: HostCtx) => Promise<T>,
  ): Promise<T>;
  /** Not a step. */
  log(message: string): void;
}

/** Wraps the step API; its methods are tagged, so it isn't opaque. */
export declare function createHost(step: StepApi): HostCtx;
