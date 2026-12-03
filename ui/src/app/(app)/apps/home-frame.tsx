"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

import type { App } from "@/lib/apps";
import { StrutFrame } from "./strut-frame";

/** Dispatched in the browser when Jamie's branding changes so the already-mounted frame reloads. */
export const RELOAD_HOME_EVENT = "stadeum:reload-home";

/**
 * The assistant's frame, held by the (app) layout above every page: shown
 * on the home, kept open but hidden everywhere else, so coming back is
 * instant and nothing typed in it is lost. The home's `?input=` is read
 * here, as a layout gets no search params; off the home the frame gets
 * none and leaves the URL alone. Another app that opens the assistant at
 * a chat (`strut:open`) lands on `/?input=session%3D<id>`: the frame, now
 * shown, opens there afresh unless it is at that chat already.
 */
export function HomeFrame({ app, origin }: { app: Pick<App, "name" | "title">; origin: string }) {
  const shown = usePathname() === "/";
  const input = useSearchParams().get("input");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const onReload = () => setReload((n) => n + 1);
    window.addEventListener(RELOAD_HOME_EVENT, onReload);
    return () => window.removeEventListener(RELOAD_HOME_EVENT, onReload);
  }, []);

  return <StrutFrame key={reload} app={app.name} title={app.title} origin={origin} shown={shown} input={shown && input ? input : undefined} />;
}
