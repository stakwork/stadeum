import { cache } from "react";

import { unpinnedApps } from "@/lib/app-pins";
import { isAdmin } from "@/lib/roles";
import { listApps as strutApps, type StrutApp } from "@/lib/strut/client";

/**
 * The apps a person opens: strut's `GET /apps`, never a list of our own
 * (AGENTS.md rule 2). Stadeum orders them and frames the one opened.
 */

export interface App {
  /** Strut's name; may contain `/` (`strut/jamie`). */
  name: string;
  title: string;
  description?: string;
  /** Stadeum's page for it: `/` for the assistant, else `/apps/<name, encoded>`. */
  href: string;
  /** The assistant, Jamie: the home. */
  assistant: boolean;
  /** In the rail: every app but the ones an admin unpinned (`./app-pins.ts`). */
  pinned: boolean;
}

/**
 * Jamie, the person's assistant, which strut seeds on every server: the
 * home, ahead of every other app. A host opens it by this name (strut
 * `specs/API.md` §14.11). `strut/assistant` is its name on strut images
 * before 3e0f23b (stakwork/strut#528); later ones remove it at boot.
 */
const ASSISTANT = new Set(["strut/jamie", "strut/assistant"]);

/**
 * Listed by `GET /apps` but not a page a person opens: `strut/views` is the
 * component library other apps import (§14). The listing has no field that
 * tells a library from a page, so it is named here.
 */
const NOT_OPENED = new Set(["strut/views"]);

/** Whether a person opens the app at all. */
export const isOpened = (name: string) => !NOT_OPENED.has(name);

/**
 * Strut's Earnings (§14.14): the wallet and what paid runs earned, an
 * admin's alone, as any admin-only app (`adminApps`), but at its own
 * page (`/earnings`). A strut without it (one older
 * than stakwork/strut#650, or seeded with `earnings: false`) lists none.
 */
export const EARNINGS = "strut/earnings";

/**
 * Strut's Selling (§14.14): what anyone may run on the box and for how
 * much, an admin's alone, framed on the Publishing page (`/publishing`)
 * beside what the box lists. A strut that lists none shows nothing there.
 */
export const SELLING = "strut/selling";

/** The admin-only apps that live on a page of stadeum's own, and that page. */
const ADMIN_PAGES: Readonly<Record<string, string>> = { [EARNINGS]: "/earnings", [SELLING]: "/publishing" };

const STRUT_APPS_TIMEOUT_MS = 5_000;

export const appHref = (name: string) => (ASSISTANT.has(name) ? "/" : `/apps/${encodeURIComponent(name)}`);

/** Where an admin-only app opens: its own page, else at its name. */
export const adminAppHref = (name: string) => ADMIN_PAGES[name] ?? appHref(name);

/** Whether `name` is the assistant, the home: never pinned or unpinned. */
export const isAssistant = (name: string) => ASSISTANT.has(name);

/** The assistant first, then the rest by title. */
export function launcherOrder<T extends Pick<StrutApp, "name" | "title">>(apps: T[]): T[] {
  const rank = (a: T) => (ASSISTANT.has(a.name) ? 0 : 1);
  return apps
    .filter((a) => isOpened(a.name))
    .sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title) || a.name.localeCompare(b.name));
}

/**
 * The launcher's apps: everyone's. Stadeum lists with its key, which strut
 * answers as full scope, so an admin-only app (`admin: true`, §14.14) is
 * in the listing and is left out here: these are every person's. An
 * admin's rail adds those (`adminApps`, `railApps`). `unpinned`: the apps
 * an admin took out of the rail.
 */
export function launcherApps(apps: StrutApp[], unpinned: ReadonlySet<string> = new Set()): App[] {
  return launcherOrder(apps.filter((a) => !a.admin)).map((a) => ({
    name: a.name,
    title: a.title,
    ...(a.description ? { description: a.description } : {}),
    href: appHref(a.name),
    assistant: ASSISTANT.has(a.name),
    pinned: !unpinned.has(a.name),
  }));
}

/**
 * The apps in the rail: every pinned app, every new app among them; an
 * admin-only one only in an admin's. An unpinned app is simply not in the
 * rail: an admin still opens it from the Apps page in Settings.
 */
export function railApps(launcher: App[], admin: App[]): { apps: App[] } {
  return { apps: launcherOrder([...launcher, ...admin].filter((a) => a.pinned)) };
}

/**
 * The launcher's apps, read once per request (the layout's rail and the
 * page share it). `null` when strut does not answer: every stadeum page
 * still renders without them.
 */
export const listApps = cache(async (): Promise<App[] | null> => {
  const apps = await strutListing();
  return apps && launcherApps(apps, await unpinnedApps());
});

/**
 * The admin-only apps (`admin: true`, §14.14) for a person with `role`:
 * an admin's, by title; none for anyone else. Earnings has its own page
 * (`/earnings`) and Selling is on Publishing's; the others open at their
 * name, as any app does.
 */
export function adminAppsFor(role: string, apps: StrutApp[] | null, unpinned: ReadonlySet<string> = new Set()): App[] {
  if (!isAdmin(role) || !apps) return [];
  return apps
    .filter((a) => a.admin && isOpened(a.name) && !ASSISTANT.has(a.name))
    .sort((a, b) => a.title.localeCompare(b.title) || a.name.localeCompare(b.name))
    .map((a) => ({
      name: a.name,
      title: a.title,
      ...(a.description ? { description: a.description } : {}),
      href: adminAppHref(a.name),
      assistant: false,
      pinned: !unpinned.has(a.name),
    }));
}

/** `adminAppsFor` on this request's listing; strut is not asked for a member. */
export const adminApps = async (role: string) =>
  isAdmin(role) ? adminAppsFor(role, await strutListing(), await unpinnedApps()) : [];

/**
 * Whether strut lists `name` as an admin's alone. `false` when strut does
 * not answer: strut refuses a member's session an admin-only app anyway.
 */
export const isAdminOnly = async (name: string) => !!(await strutListing())?.some((a) => a.name === name && a.admin);

/** `GET /apps`, once per request; `null` when strut does not answer. */
const strutListing = cache(async (): Promise<StrutApp[] | null> => {
  try {
    return await strutApps(STRUT_APPS_TIMEOUT_MS);
  } catch (err) {
    console.warn(`[apps] GET /apps failed: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
});
