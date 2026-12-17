/**
 * The actor string for a person: `<email-local>-<userId>`, or `peel-<8-hex>-<userId>`
 * for a Peel-only person without an email. The same value is the macaroon `user_id`,
 * the Bifrost customer + VK name, and the Strut actor (`x-strut-actor`, the delegation
 * URL, the embed JWT `sub`). Computed once at user creation and stored, so an email
 * change never moves anyone's spend. (Hive: `buildBifrostName`, `reconciler.ts:736-742`.)
 */
export function buildActor(email: string | null | undefined, userId: string, peelPubkey?: string | null): string {
  if (email) {
    const local = (email.split("@")[0] ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 39);
    if (local) return `${local}-${userId}`;
  }
  if (peelPubkey) {
    const prefix = peelPubkey.trim().toLowerCase().slice(0, 8);
    if (prefix) return `peel-${prefix}-${userId}`;
  }
  return userId;
}
