"use server";

import { revalidatePath } from "next/cache";

import { setAppPinned } from "@/lib/app-pins";
import { isSeeded } from "@/lib/app-versions";
import { isAssistant, isOpened } from "@/lib/apps";
import { env } from "@/lib/env";
import { domainProblem, ownNames, setDomains, typedDomains, withNeeds, withoutApp } from "@/lib/public-view";
import { requireAdmin } from "@/lib/session";
import {
  BrandUnsupportedError,
  deleteApp,
  getAppVersions,
  getBrand,
  getPublicView,
  getPublicViewNeeds,
  listApps,
  putBrand,
  putPublicView,
  setAppLive,
  StrutHttpError,
  type LiveTarget,
  type StrutBrand,
} from "@/lib/strut/client";

/** A refusal in strut's own words; `instead`: the version a refused Restore can make live as it is now. */
export type ChangeResult = { error?: string; instead?: string };

const VERSION_RE = /^(v\d+|latest)$/;
const RELEASE_RE = /^r\d+$/;

function refusal(err: unknown): string {
  if (err instanceof StrutHttpError) return err.detail ?? `Strut answered ${err.status}.`;
  return "Strut isn’t answering. Nothing changed.";
}

/** What people open: `PUT /apps/:name/active`, as this admin. */
export async function makeLive(name: string, target: LiveTarget, instead?: string): Promise<ChangeResult> {
  const me = await requireAdmin();
  const valid = "release" in target ? RELEASE_RE.test(target.release) : VERSION_RE.test(target.version);
  if (!isOpened(name) || !valid) return { error: "That change isn’t allowed." };
  try {
    await setAppLive(name, "release" in target ? { release: target.release } : { version: target.version }, me.actor);
  } catch (err) {
    return { error: refusal(err), ...(instead && "release" in target && VERSION_RE.test(instead) ? { instead } : {}) };
  }
  // Every page: the rail lists the apps too.
  revalidatePath("/", "layout");
  return {};
}

/** Whether anyone may be shown the app: one a person opens, not the assistant (the home) nor an admin's own. Its title, for the words. */
async function shareable(name: unknown): Promise<{ titleOf: (n: string) => string } | null> {
  if (typeof name !== "string" || name.length > 200 || !isOpened(name) || isAssistant(name)) return null;
  const apps = await listApps();
  const app = apps.find((a) => a.name === name);
  if (!app || app.admin) return null;
  return { titleOf: (n) => apps.find((a) => a.name === n)?.title ?? n };
}

/** Make the app public, with what its live version needs (the lines strut adds on an admin's yes to `app/make-public`). Strut holds it at that version. */
export async function makePublic(name: string): Promise<ChangeResult> {
  const me = await requireAdmin();
  try {
    if (!(await shareable(name))) return { error: "That change isn’t allowed." };
    const [view, needs] = await Promise.all([getPublicView(), getPublicViewNeeds(name)]);
    if (!needs.app) return { error: "Strut has no version of it to show." };
    await putPublicView(withNeeds(view, needs), me.actor);
  } catch (err) {
    return { error: refusal(err) };
  }
  revalidatePath("/", "layout");
  return {};
}

/** Take the app out of the public view, its domains with it. What it shared stays, as in strut's own tab. */
export async function stopSharing(name: string): Promise<ChangeResult> {
  const me = await requireAdmin();
  try {
    if (!(await shareable(name))) return { error: "That change isn’t allowed." };
    const view = await getPublicView();
    if (view.apps.some((a) => a.name === name)) await putPublicView(withoutApp(view, name), me.actor);
  } catch (err) {
    return { error: refusal(err) };
  }
  revalidatePath("/", "layout");
  return {};
}

/** The app's own domains, as typed (commas or spaces between); an empty box takes them away. */
export async function setAppDomains(name: string, text: string): Promise<ChangeResult> {
  const me = await requireAdmin();
  if (typeof text !== "string" || text.length > 2000) return { error: "That change isn’t allowed." };
  try {
    const ok = await shareable(name);
    if (!ok) return { error: "That change isn’t allowed." };
    const view = await getPublicView();
    if (!view.apps.some((a) => a.name === name)) return { error: "Make it public first." };
    const domains = typedDomains(text);
    const problem = domainProblem(domains, name, view, ownNames(env.publicUrl()), ok.titleOf);
    if (problem) return { error: problem };
    await putPublicView(setDomains(view, name, domains), me.actor);
  } catch (err) {
    return { error: refusal(err) };
  }
  revalidatePath("/", "layout");
  return {};
}

/** Pin the app to the rail, or take it out: stadeum's, nothing in strut moves. */
export async function pin(name: string, pinned: boolean): Promise<ChangeResult> {
  await requireAdmin();
  if (typeof name !== "string" || name.length > 200 || !isOpened(name) || isAssistant(name) || typeof pinned !== "boolean") {
    return { error: "That change isn’t allowed." };
  }
  await setAppPinned(name, pinned);
  revalidatePath("/", "layout");
  return {};
}

/** Unpublish the app: `DELETE /apps/:name`, as this admin. Not the assistant, and not an app strut seeds (it would come back at the next start). */
export async function remove(name: string): Promise<ChangeResult> {
  const me = await requireAdmin();
  if (typeof name !== "string" || name.length > 200 || !isOpened(name) || isAssistant(name)) return { error: "That change isn’t allowed." };
  try {
    const v = await getAppVersions(name);
    if (isSeeded(v)) return { error: "Strut makes this app at every start, so it can’t be deleted. Unpin it instead." };
    await deleteApp(name, me.actor);
  } catch (err) {
    return { error: refusal(err) };
  }
  await setAppPinned(name, true); // forget the unpin: a later app of this name starts pinned
  try {
    const { brand } = await getBrand();
    if (brand.unbranded?.includes(name)) {
      const unbranded = brand.unbranded.filter((n) => n !== name);
      const next: StrutBrand = { ...brand };
      if (unbranded.length) next.unbranded = unbranded;
      else delete next.unbranded;
      await putBrand(next);
    }
  } catch (err) {
    if (!(err instanceof BrandUnsupportedError)) {
      console.warn(`[apps] failed to prune ${name} from brand.unbranded: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  revalidatePath("/", "layout");
  return {};
}
