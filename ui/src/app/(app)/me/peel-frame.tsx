"use client";

import { StrutFrame } from "../apps/strut-frame";

/**
 * Link Peel, drawn by strut's Jamie app opened at `view=peel` (its Peel link
 * list and Link Peel) and framed inside this page. Stadeum draws none of it
 * (AGENTS.md rule 2).
 */
export function PeelFrame({ app, origin }: { app: string; origin: string }) {
  return <StrutFrame app={app} input="view=peel" origin={origin} title="Peel" inline />;
}
