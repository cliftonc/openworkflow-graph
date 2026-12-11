import type { HostCtx } from "./host.js";

/** A helper from a package consumed through its built `dist`: no body. */
export declare function publishRelease(
  ctx: HostCtx,
  version: string,
): Promise<void>;
