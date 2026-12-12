import { defineWorkflow } from "openworkflow";

type Source =
  | { type: "postgres"; url: string }
  | { type: "s3"; bucket: string }
  | { type: "api"; endpoint: string };

declare const sync: {
  lock(): Promise<string>;
  unlock(lock: string): Promise<void>;
  pages(source: Source): Promise<number>;
  dump(url: string, page: number): Promise<number>;
  list(bucket: string, page: number): Promise<number>;
  fetch(endpoint: string, page: number): Promise<number>;
  report(rows: number): Promise<void>;
};

export const nightlySync = defineWorkflow<
  { sources: Source[]; dryRun?: boolean },
  number
>({ name: "nightly-sync", version: "5" }, async ({ input, step }) => {
  const lock = await step.run({ name: "lock" }, () => sync.lock());
  let rows = 0;
  try {
    for (const source of input.sources) {
      const pages = await step.run({ name: `pages:${source.type}` }, () =>
        sync.pages(source),
      );
      for (let page = 0; page < pages; page++) {
        switch (source.type) {
          case "postgres":
            rows += await step.run({ name: `dump:${page}` }, () =>
              sync.dump(source.url, page),
            );
            break;
          case "s3":
            rows += await step.run({ name: `list:${page}` }, () =>
              sync.list(source.bucket, page),
            );
            break;
          default:
            rows += await step.run({ name: `fetch:${page}` }, () =>
              sync.fetch(source.endpoint, page),
            );
        }
      }
    }
    input.dryRun ||
      (await step.run({ name: "report" }, () => sync.report(rows)));
  } finally {
    await step.run({ name: "unlock" }, () => sync.unlock(lock));
  }
  return rows;
});
