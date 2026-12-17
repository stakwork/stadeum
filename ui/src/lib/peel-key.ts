/**
 * Canonical Peel (Sphinx) public key helpers. Pure, with no Node imports,
 * so both server modules and client components can share them.
 */

const PUBKEY_RE = /^0[23][0-9a-f]{64}$/;
const SPHINX_ADDRESS_RE = /^(0[23][0-9a-f]{64})_0[23][0-9a-f]{64}_\d+$/;

/**
 * Normalizes a Peel pubkey or full Sphinx address (`<66-hex>_<lsp-66-hex>_<scid>`)
 * to a lowercase 66-hex compressed secp256k1 pubkey, or null if invalid.
 */
export function parsePeelPubkey(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toLowerCase();
  if (PUBKEY_RE.test(trimmed)) return trimmed;
  const match = SPHINX_ADDRESS_RE.exec(trimmed);
  return match ? match[1]! : null;
}

/**
 * Returns the normalized full Sphinx address if valid and its leading pubkey
 * matches `pubkey`, else undefined.
 */
export function validSphinxAddress(raw: unknown, pubkey: string): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim().toLowerCase();
  const match = SPHINX_ADDRESS_RE.exec(trimmed);
  return match && match[1] === pubkey.toLowerCase() ? trimmed : undefined;
}

/** Strut's canonical account string for a Peel pubkey. */
export const sphinxAccount = (pubkey: string): string => `sphinx:${pubkey.toLowerCase()}`;

/** A pubkey as a person reads it: its ends. */
export const shortPubkey = (key: string): string => (key.length > 16 ? `${key.slice(0, 8)}…${key.slice(-6)}` : key);

/** Primary display label for a person: name, else email, else short Peel pubkey. */
export function personLabel(p: { name?: string | null; email?: string | null; peelPubkey?: string | null; actor?: string }): string {
  return p.name?.trim() || p.email || (p.peelPubkey ? shortPubkey(p.peelPubkey) : p.actor ?? "Unknown");
}

/** Secondary identifier shown under a person's name, if any. */
export function personSecondary(p: { name?: string | null; email?: string | null; peelPubkey?: string | null }): string | null {
  if (p.name?.trim()) return p.email || (p.peelPubkey ? shortPubkey(p.peelPubkey) : null);
  if (p.email && p.peelPubkey) return shortPubkey(p.peelPubkey);
  return null;
}
