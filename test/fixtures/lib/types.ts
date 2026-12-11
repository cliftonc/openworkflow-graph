import type { defineWorkflow } from "openworkflow";

/** OpenWorkflow's StepApi, which the package doesn't export by name. */
export type StepApi = Parameters<
  Parameters<typeof defineWorkflow>[1]
>[0]["step"];
