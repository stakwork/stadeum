"use server";

import { revalidatePath } from "next/cache";

import { removeImage as remove, saveImage as save, type Setting } from "@/lib/ops/added";
import { readStatus, request, saveUpdates } from "@/lib/ops/store";
import { requireAdmin } from "@/lib/session";

export type FormState = { ok?: string; error?: string };

export async function saveSchedule(_prev: FormState, form: FormData): Promise<FormState> {
  await requireAdmin();
  const saved = await saveUpdates({
    start: String(form.get("start") ?? ""),
    end: String(form.get("end") ?? ""),
    timeZone: String(form.get("timeZone") ?? ""),
    enabled: form.get("enabled") === "on",
  });
  if (!saved.ok) return { error: saved.error };
  revalidatePath("/updates");
  revalidatePath("/backups");
  return { ok: "Saved." };
}

export async function checkNow() {
  await requireAdmin();
  await request("check");
  revalidatePath("/updates");
}

export async function updateNow() {
  await requireAdmin();
  await request("update");
  revalidatePath("/updates");
}

/**
 * "Upgrade Neo4j": let the held release in. The target is what the page
 * showed; ops moves only to it, after a fresh backup, so a release that
 * moved on since is held again.
 */
export async function confirmRelease(form: FormData) {
  await requireAdmin();
  const target = String(form.get("target") ?? "");
  const held = (await readStatus())?.status.release?.held ?? [];
  if (!held.length || held.map((h) => h.to).join(",") !== target) return;
  await request("confirm", target);
  revalidatePath("/updates");
}

/** The settings rows of the image form: `setting-<i>-name`, `-value`, `-strut`; a row with no name is left out. */
function settingsFrom(form: FormData): Setting[] {
  const rows = new Set([...form.keys()].map((k) => /^setting-(\d+)-name$/.exec(k)?.[1]).filter((i): i is string => i !== undefined));
  return [...rows]
    .map((i) => ({
      name: String(form.get(`setting-${i}-name`) ?? "").trim(),
      value: String(form.get(`setting-${i}-value`) ?? ""),
      strut: form.get(`setting-${i}-strut`) === "on",
    }))
    .filter((s) => s.name);
}

/** Add an image, or change one: ops brings the box to it on its next tick. */
export async function saveImage(_prev: FormState, form: FormData): Promise<FormState> {
  await requireAdmin();
  // The stack's own services, as ops last said them: an image may not take one's name.
  const taken = new Set(((await readStatus())?.status.services ?? []).filter((s) => !s.added).map((s) => s.service));
  const saved = await save(
    {
      name: String(form.get("name") ?? ""),
      image: String(form.get("image") ?? ""),
      chromium: form.get("chromium") === "on",
      keep: String(form.get("keep") ?? ""),
      cpus: String(form.get("cpus") ?? ""),
      memoryGb: String(form.get("memoryGb") ?? ""),
      settings: settingsFrom(form),
    },
    taken,
  );
  revalidatePath("/updates");
  if (!saved.ok) return { error: saved.error };
  return { ok: "Saved. Applied within a minute." };
}

export async function removeImage(form: FormData) {
  await requireAdmin();
  await remove(String(form.get("name") ?? ""));
  revalidatePath("/updates");
}
