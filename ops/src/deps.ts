import type { Stack } from "./compose.js";
import type { Phase } from "./contract.js";
import type { StrutApi } from "./strut.js";

/** What updates and backups run on. Tests pass fakes. */
export interface Deps {
  stack: Stack;
  strut: StrutApi;
  log: (msg: string) => void;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  /** Say what ops is doing now (stadeum-ui's Updates and Backups pages). Never throws. */
  phase: (phase: Phase, detail?: string) => Promise<void>;
}

/** How long, said briefly: "45 s", "3 min". */
export function took(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 120 ? `${s} s` : `${Math.round(s / 60)} min`;
}

export const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
