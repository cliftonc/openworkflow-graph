import type { StepApi } from "./types.js";

/** A host's workflow context: steps behind an interface. */
export interface HostCtx {
  /** @openworkflow-step kind=agent name=0 */
  agent(phase: string, prompt: string): Promise<string>;
  /** @openworkflow-step kind=bash name=0 */
  bash(name: string, command: string): Promise<number>;
  /** Not a step. */
  log(message: string): void;
}

/** Wraps the step API; its methods are tagged, so it isn't opaque. */
export declare function createHost(step: StepApi): HostCtx;
