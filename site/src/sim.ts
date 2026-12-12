// A scripted OpenWorkflow run: events that create and settle step attempts,
// replayed into exactly the rows `backend.listStepAttempts()` returns.
import type { AttemptRecord, RunRecord } from "openworkflow-graph/live";

export type OwKind =
  "function" | "sleep" | "workflow" | "signal-send" | "signal-wait";

export type SimEvent =
  | {
      type: "start";
      step: string;
      kind: OwKind;
      context?: unknown;
      child?: string;
      /** seconds of simulated time this event takes */
      dt: number;
    }
  | {
      type: "finish";
      step: string;
      status: "completed" | "failed";
      error?: string;
      dt: number;
    }
  | { type: "run"; status: string; error?: string; dt: number };

export interface Scenario {
  id: string;
  label: string;
  blurb: string;
  workflow: string;
  /** The host records its own steps: match by name only. */
  hostKinds?: boolean;
  events: SimEvent[];
}

export interface Frame {
  attempts: AttemptRecord[];
  run: RunRecord;
  at: Date;
  event: SimEvent | undefined;
  /** what changed, for the log */
  note: string;
}

const EPOCH = Date.UTC(2026, 11, 12, 9, 0, 0);

/** Every frame of a scenario: frame 0 is the run just enqueued. */
export function frames(scenario: Scenario): Frame[] {
  const attempts: AttemptRecord[] = [];
  let run: RunRecord = { status: "pending" };
  let clock = EPOCH;
  const out: Frame[] = [
    {
      attempts: [],
      run,
      at: new Date(clock),
      event: undefined,
      note: "run enqueued",
    },
  ];
  for (const event of scenario.events) {
    clock += event.dt * 1000;
    const now = new Date(clock);
    let note = "";
    if (event.type === "start") {
      if (run.status === "pending") {
        run = { status: "running" };
      }
      const attempt: AttemptRecord = {
        stepName: event.step,
        kind: event.kind,
        status: "running",
        stepIndex: attempts.length,
        context: event.context ?? null,
        error: null,
        childWorkflowRunId: event.child ?? null,
        startedAt: now,
        finishedAt: null,
        createdAt: now,
      };
      attempts.push(attempt);
      if (event.kind === "sleep" || event.kind === "signal-wait") {
        run = { status: "sleeping" };
      } else if (run.status === "sleeping") {
        run = { status: "running" };
      }
      const retry = attempts.filter((a) => a.stepName === event.step).length;
      note =
        retry > 1
          ? `retry ${event.step} (attempt ${String(retry)})`
          : `start ${event.step}`;
    } else if (event.type === "finish") {
      const index = attempts.findLastIndex((a) => a.stepName === event.step);
      const previous = attempts[index];
      if (previous) {
        attempts[index] = {
          ...previous,
          status: event.status,
          error: event.error === undefined ? null : { message: event.error },
          finishedAt: now,
        };
      }
      if (event.status === "failed") {
        run = { status: "pending" };
        note = `${event.step} failed: ${event.error ?? "error"}`;
      } else {
        run = { status: "running" };
        note = `${event.step} done`;
      }
    } else {
      run =
        event.error === undefined
          ? { status: event.status }
          : { status: event.status, error: { message: event.error } };
      note = `run ${event.status}`;
    }
    out.push({
      attempts: structuredClone(attempts),
      run,
      at: now,
      event,
      note,
    });
  }
  return out;
}

/** A small DSL for writing scenarios. */
export class Script {
  readonly events: SimEvent[] = [];

  start(
    step: string,
    kind: OwKind = "function",
    dt = 1,
    extra: { context?: unknown; child?: string } = {},
  ): this {
    this.events.push({ type: "start", step, kind, dt, ...extra });
    return this;
  }

  done(step: string, dt = 3): this {
    this.events.push({ type: "finish", step, status: "completed", dt });
    return this;
  }

  fail(step: string, error: string, dt = 3): this {
    this.events.push({ type: "finish", step, status: "failed", error, dt });
    return this;
  }

  /** start + done */
  step(step: string, dt = 3): this {
    return this.start(step).done(step, dt);
  }

  /** start every name, then finish them in order */
  fanOut(names: string[], failing: Record<string, string> = {}): this {
    names.forEach((n, i) => this.start(n, "function", i === 0 ? 1 : 0.2));
    for (const n of names) {
      const error = failing[n];
      if (error === undefined) {
        this.done(n, 2);
      } else {
        this.fail(n, error, 2);
      }
    }
    return this;
  }

  sleep(step: string, seconds: number): this {
    const resumeAt = new Date(
      EPOCH + (this.elapsed() + 1 + seconds) * 1000,
    ).toISOString();
    return this.start(step, "sleep", 1, {
      context: { kind: "sleep", resumeAt },
    }).done(step, seconds);
  }

  waitFor(step: string, signal: string, seconds: number, resolve = true): this {
    this.start(step, "signal-wait", 1, {
      context: {
        kind: "signal-wait",
        signal,
        timeoutAt: new Date(
          EPOCH + (this.elapsed() + 86_400) * 1000,
        ).toISOString(),
      },
    });
    return resolve ? this.done(step, seconds) : this;
  }

  run(status: string, error?: string, dt = 1): this {
    this.events.push(
      error === undefined
        ? { type: "run", status, dt }
        : { type: "run", status, error, dt },
    );
    return this;
  }

  private elapsed(): number {
    return this.events.reduce((sum, e) => sum + e.dt, 0);
  }
}
