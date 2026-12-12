import type { ReactElement } from "react";

/** 24×24 stroke icons (Lucide-style paths, ISC). */
const PATHS: Record<string, string[]> = {
  play: ["M6 4l14 8-14 8z"],
  moon: ["M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z"],
  layers: ["M12 2 2 7l10 5 10-5-10-5z", "m2 17 10 5 10-5", "m2 12 10 5 10-5"],
  send: ["m22 2-7 20-4-9-9-4z", "M22 2 11 13"],
  inbox: [
    "M22 12h-6l-2 3h-4l-2-3H2",
    "M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z",
  ],
  sparkles: [
    "M9.94 14.06 8 20l-1.94-5.94L0 12l6.06-1.94L8 4l1.94 6.06L16 12z",
    "M19 3v4",
    "M21 5h-4",
  ],
  terminal: ["m4 17 6-6-6-6", "M12 19h8"],
  hand: [
    "M18 11V6a2 2 0 0 0-4 0v1",
    "M14 10V4a2 2 0 0 0-4 0v2",
    "M10 10.5V6a2 2 0 0 0-4 0v8",
    "M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15",
  ],
  bell: [
    "M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9",
    "M10.3 21a1.94 1.94 0 0 0 3.4 0",
  ],
  box: [
    "M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z",
    "m3.3 7 8.7 5 8.7-5",
    "M12 22V12",
  ],
  branch: [
    "M6 3v12",
    "M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
    "M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
    "M18 9a9 9 0 0 1-9 9",
  ],
  repeat: [
    "m17 2 4 4-4 4",
    "M3 11v-1a4 4 0 0 1 4-4h14",
    "m7 22-4-4 4-4",
    "M21 13v1a4 4 0 0 1-4 4H3",
  ],
  split: [
    "M16 3h5v5",
    "M8 3H3v5",
    "M12 22v-8.3a4 4 0 0 0-1.17-2.83L3 3",
    "m15 9 6-6",
  ],
  merge: ["m8 6 4-4 4 4", "M12 2v10.3a4 4 0 0 1-1.17 2.83L4 22", "m20 22-5-5"],
  shield: [
    "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z",
  ],
  broom: [
    "m13 11 9-9",
    "M14.6 12.6c.8.8.9 2.1.2 3L10 22l-8-8 6.4-4.8c.9-.7 2.2-.6 3 .2z",
    "m6.8 10.4 6.8 6.8",
  ],
  alert: [
    "m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3z",
    "M12 9v4",
    "M12 17h.01",
  ],
  eyeOff: [
    "M9.88 9.88a3 3 0 1 0 4.24 4.24",
    "M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68",
    "M6.61 6.61A13.53 13.53 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61",
    "m2 2 20 20",
  ],
  fn: ["M10 21V7a4 4 0 0 1 4-4h1", "M6 11h8"],
  check: ["M20 6 9 17l-5-5"],
  stop: ["M5 5h14v14H5z"],
  workflow: ["M3 3h7v7H3z", "M14 14h7v7h-7z", "M7 10v4a3 3 0 0 0 3 3h4"],
};

export function Icon({ name }: { name: string }): ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {(PATHS[name] ?? PATHS["box"] ?? []).map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

/** Icon and hue for each step kind; unknown host kinds get a neutral box. */
export const STEP_KINDS: Record<
  string,
  { icon: string; hue: string; label?: string }
> = {
  run: { icon: "play", hue: "#475569" },
  sleep: { icon: "moon", hue: "#0284c7" },
  runWorkflow: { icon: "layers", hue: "#4f46e5", label: "workflow" },
  sendSignal: { icon: "send", hue: "#0d9488", label: "send signal" },
  waitForSignal: { icon: "inbox", hue: "#0d9488", label: "wait for signal" },
  agent: { icon: "sparkles", hue: "#7c3aed" },
  bash: { icon: "terminal", hue: "#334155" },
  approval: { icon: "hand", hue: "#d97706" },
  notify: { icon: "bell", hue: "#db2777" },
  phase: { icon: "workflow", hue: "#0891b2" },
};

export function stepKind(kind: string | undefined): {
  icon: string;
  hue: string;
  label: string;
} {
  const known = kind === undefined ? undefined : STEP_KINDS[kind];
  return {
    icon: known?.icon ?? "box",
    hue: known?.hue ?? "#6b7280",
    label: known?.label ?? kind ?? "step",
  };
}
