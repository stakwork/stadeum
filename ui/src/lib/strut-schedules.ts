import { db } from "@/lib/db";
import { listSchedules, setWorkflowOwner } from "@/lib/strut/client";

/**
 * Who pays for the work strut does on its own schedule, with nobody asking:
 * the dream that tends the organization's memory is one. Every model call
 * here is on a person's budget (`STRUT_MOTHERSHIP_REQUIRED`), and strut runs
 * a schedule as its workflow's owner. Strut's own workflows come with none,
 * so on a new box they would launch nothing.
 *
 * Upkeep gives each one that is on, and has nobody to pay, the box's owner:
 * the admin who has been here longest, the first one on most boxes. One
 * whose owner was removed from here goes to them too, since a removed
 * person's model access ends. An owner who is a person here is never
 * changed, whoever chose them, and neither is a schedule a package or a
 * person made.
 *
 * Returns the workflows given an owner. Throws when strut doesn't answer,
 * for upkeep to try again.
 */
export async function payForStrutSchedules(): Promise<string[]> {
  const on = (await listSchedules()).filter((s) => s.fromStrut && s.enabled);
  if (!on.length) return [];
  const people = await db.user.findMany({ select: { actor: true, role: true }, orderBy: { createdAt: "asc" } });
  const owner = people.find((p) => p.role === "admin");
  if (!owner) return [];
  const here = new Set(people.map((p) => p.actor));
  const unpaid = new Set(on.filter((s) => !s.runsAs || !here.has(s.runsAs)).map((s) => s.workflow));
  for (const workflow of unpaid) {
    await setWorkflowOwner(workflow, owner.actor);
    console.info(`[upkeep] ${workflow}, which strut runs on a schedule, is on ${owner.actor}'s budget`);
  }
  return [...unpaid];
}
