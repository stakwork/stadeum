import { createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import type { PeerLink, User } from "@prisma/client";

import { decryptField, encryptField } from "@/lib/crypto";
import { db } from "@/lib/db";
import { env, hostName } from "@/lib/env";
import { isAdmin } from "@/lib/roles";
import { deletePeer, deletePeerPerson, listPeerIds, mintPersonToken, putPeer, putPeerPerson } from "@/lib/strut/client";

/**
 * Other Stadeums (plans/peering.md): one box works on another through
 * strut's peers. Every Stadeum plays both sides, and none registers with
 * another in advance.
 *
 * - **The box that asks.** A person types the other's address on the
 *   Account page; an admin may tick For everyone here. This box reads
 *   `<address>/.well-known/stadeum` for its name, signs a state and sends
 *   the browser to the other's `/allow`, with this box's origin as
 *   `client_id` and a PKCE challenge. The verifier is derived from the
 *   state's nonce under this box's key, so nothing is kept until the
 *   exchange and the verifier never leaves the box. The callback trades
 *   the one-use code for a person token at the other's token route, server
 *   to server, writes it to strut's peer record, and keeps the link
 *   (`PeerLink`). The upkeep loop renews the token before it ends.
 * - **The box that allows.** `/allow` names who asks by its host, and an
 *   admin's Allow makes a grant (`PeerGrant`) with a code good once for a
 *   minute, sent only to the callback on the asking origin. The token route
 *   spends it against the verifier and mints a one-day person token through
 *   strut (`POST /peers/tokens`), with a credential to renew it while the
 *   grant stands. Remove here deletes the grant: the token the other box
 *   holds ends within a day.
 *
 * Two kinds of link (plans/peering.md §4): the box's, whose token is the
 * peer record's own, for everyone here; and a person's own, which strut
 * keeps under their actor and uses in place of the box's for their work.
 * Every link to one box shares one peer id, so people ask for it the same
 * way either way. No token is ever in a URL, and nothing here logs a code
 * or a token.
 */

/** A person token's life, in days: Remove on the box that allowed takes effect within it. */
export const TOKEN_DAYS = 1;
/** A link is renewed once less than this is left on its token. */
export const RENEW_WITHIN_MS = 12 * 60 * 60 * 1000;
/** A code is good once, for a minute. */
export const CODE_TTL_MS = 60_000;
/** A state is good for an hour, as the connect seam's. */
export const STATE_TTL_MS = 60 * 60 * 1000;
/** Where the box that allows sends the browser back, on the asking origin. */
export const CALLBACK_PATH = "/api/stadeums/callback";
const TOKEN_PATH = "/api/stadeums/token";
const REVOKE_PATH = "/api/stadeums/revoke";
const FETCH_TIMEOUT_MS = 10_000;
const BODY_MAX = 64 * 1024;
const NAME_MAX = 100;

// ── addresses ──────────────────────────────────────────────────────────

const isLocal = (host: string) => host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1";

/** This box's own origin. */
export const ownOrigin = () => new URL(env.publicUrl()).origin;

/** Local mode: this box on plain http at a local name (stack/dev.yml). Only then is another box's http address taken, and only a local one. */
function localMode(): boolean {
  const own = new URL(env.publicUrl());
  return own.protocol === "http:" && isLocal(own.hostname);
}

/**
 * A box's origin from an address as typed (`team.example.com`, with or
 * without `https://` and a trailing `/`), or null. https, at a DNS name:
 * never an IP address or a name with no dot, so it can't name a service
 * on this box's own network, and none of those has a certificate for a
 * public name. Plain http only at a local name, in local mode.
 */
export function asOrigin(typed: string): string | null {
  const raw = typed.trim();
  if (!raw || raw.length > 300) return null;
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw);
  let url: URL;
  try {
    url = new URL(scheme ? raw : `https://${raw}`);
    if (!scheme && localMode() && isLocal(url.hostname)) url = new URL(`http://${raw}`);
  } catch {
    return null;
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") return null;
  const host = url.hostname;
  if (url.protocol === "http:") return localMode() && isLocal(host) ? url.origin : null;
  if (url.protocol !== "https:") return null;
  if (isLocal(host)) return localMode() ? url.origin : null;
  if (!host.includes(".") || /^[\d.]+$/.test(host) || host.startsWith("[")) return null;
  return url.origin;
}

/** The address a person reads: the origin's host. */
export const hostOf = (origin: string) => new URL(origin).host;

/**
 * A strut address another box gave, taken only at its own host or under it
 * (`strut.team.example.com`), https; a local one in local mode. Otherwise a
 * dishonest box could point this box's strut at a service on its network.
 */
export function strutOk(strut: unknown, origin: string): strut is string {
  if (typeof strut !== "string" || strut.length > 300) return false;
  let url: URL;
  try {
    url = new URL(strut);
  } catch {
    return false;
  }
  if (url.username || url.password || url.search || url.hash) return false;
  if (url.protocol === "http:") return localMode() && isLocal(url.hostname);
  const box = new URL(origin).hostname;
  return url.protocol === "https:" && (url.hostname === box || url.hostname.endsWith(`.${box}`));
}

/** A name as a peer id strut takes: `Example Team` → `example-team`. */
export const slug = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 60)
    .replace(/-+$/, "");

/**
 * The peer id a box's address gives: the first part of its host as a slug
 * (`legal-benchmarks` for legal-benchmarks.stakwork.ai). The host is what
 * the exchange proves, and is the box's own, where names repeat: every box
 * left unnamed was once `org`, and an org's boxes share its name.
 */
const idBase = (origin: string) => slug(hostName(origin) ?? "") || "stadeum";

/** Whether a peer id is the one its box's address gives, numbered or not. */
export function followsAddress(peerId: string, origin: string): boolean {
  const base = idBase(origin);
  return peerId === base || new RegExp(`^${base}-\\d+$`).test(peerId);
}

/** What strut's peer record says of a box, for the assistant to match it by: its name, and where it is. */
const recordOf = (origin: string, strut: string, name: string) => ({ baseUrl: strut, label: name, description: `The Stadeum at ${hostOf(origin)}` });

/** What `/.well-known/stadeum` says about this box: its name and its strut's public URL. */
export const wellKnown = () => ({ name: env.orgName(), strut: env.strutPublicUrl() });

// ── the state and the verifier ─────────────────────────────────────────

/** What the state carries: which box is asked, for whom, whether for everyone here, and when. */
export interface LinkState {
  origin: string;
  actor: string;
  everyone: boolean;
  nonce: string;
  /** When it was signed, ms. */
  iat: number;
}

function stateKey(): Buffer {
  const secret = env.authSecret();
  if (!secret) throw new Error("AUTH_SECRET is not set");
  return Buffer.from(hkdfSync("sha256", secret, "", "stadeum peering state", 32));
}

const mac = (s: string) => createHmac("sha256", stateKey()).update(s).digest();
const sha256 = (s: string) => createHash("sha256").update(s).digest("base64url");

/** `<body>.<sig>`: base64url JSON, HMAC-SHA256 under a key derived from AUTH_SECRET, apart from the connect seam's. */
export function signState(s: Pick<LinkState, "origin" | "actor" | "everyone">, now = Date.now()): { state: string; nonce: string } {
  const nonce = randomBytes(16).toString("base64url");
  const body = Buffer.from(JSON.stringify({ ...s, nonce, iat: now } satisfies LinkState)).toString("base64url");
  return { state: `${body}.${mac(body).toString("base64url")}`, nonce };
}

export type StateCheck = { ok: true; state: LinkState } | { ok: false; why: "bad" | "expired" | "someone else" };

/** A state back from the other box, when this box signed it for this person within the hour. */
export function verifyState(raw: string | null, actor: string, now = Date.now()): StateCheck {
  const parts = (raw ?? "").split(".");
  if (parts.length !== 2) return { ok: false, why: "bad" };
  const [body, sig] = parts as [string, string];
  const given = Buffer.from(sig, "base64url");
  const want = mac(body);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return { ok: false, why: "bad" };
  let s: LinkState;
  try {
    s = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as LinkState;
  } catch {
    return { ok: false, why: "bad" };
  }
  if (typeof s.origin !== "string" || typeof s.nonce !== "string" || typeof s.iat !== "number" || typeof s.everyone !== "boolean") {
    return { ok: false, why: "bad" };
  }
  if (now - s.iat > STATE_TTL_MS) return { ok: false, why: "expired" };
  if (s.actor !== actor) return { ok: false, why: "someone else" };
  return { ok: true, state: s };
}

/** The PKCE verifier for a state's nonce: derived under this box's key, so it is kept nowhere and never leaves the box. */
export const verifierFor = (nonce: string) => mac(`pkce:${nonce}`).toString("base64url");
/** PKCE's S256. */
export const challengeOf = (verifier: string) => sha256(verifier);

// ── talking to the other box ───────────────────────────────────────────

/** A request to another box: no redirect followed, a small JSON answer at most. */
async function call(url: string, form?: Record<string, string>): Promise<{ status: number; data: unknown }> {
  const res = await fetch(url, {
    ...(form
      ? { method: "POST", headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form) }
      : { headers: { accept: "application/json" } }),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (Number(res.headers.get("content-length") ?? 0) > BODY_MAX) {
    await res.body?.cancel().catch(() => undefined);
    return { status: res.status, data: undefined };
  }
  const text = await res.text();
  let data: unknown;
  try {
    data = text.length <= BODY_MAX ? JSON.parse(text) : undefined;
  } catch {
    data = undefined;
  }
  return { status: res.status, data };
}

/** An OAuth error code, safe to show and log: never a token. */
const errorOf = (data: unknown): string | undefined => {
  const e = data && typeof data === "object" ? (data as { error?: unknown }).error : undefined;
  return typeof e === "string" && /^[a-z_]{1,64}$/.test(e) ? e : undefined;
};

/** The other box's name and strut, when it is a Stadeum; else null. */
export async function lookUp(origin: string): Promise<{ name: string; strut: string } | null> {
  try {
    const { status, data } = await call(`${origin}/.well-known/stadeum`);
    const d = (data ?? {}) as { name?: unknown; strut?: unknown };
    if (status !== 200 || typeof d.name !== "string" || !d.name.trim() || !strutOk(d.strut, origin)) return null;
    return { name: d.name.trim().slice(0, NAME_MAX), strut: d.strut.replace(/\/+$/, "") };
  } catch {
    return null;
  }
}

interface Token {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  name: string;
  strut: string;
}

/** The token route's answer, checked: a token, its life, B's name and a strut address it may give. */
function readToken(data: unknown, origin: string): Token | null {
  const d = (data ?? {}) as Record<string, unknown>;
  const { access_token, expires_in, refresh_token, name, strut } = d;
  if (typeof access_token !== "string" || !access_token) return null;
  if (typeof expires_in !== "number" || !Number.isFinite(expires_in) || expires_in <= 0) return null;
  if (refresh_token !== undefined && (typeof refresh_token !== "string" || !refresh_token)) return null;
  if (typeof name !== "string" || !name.trim() || !strutOk(strut, origin)) return null;
  return {
    access_token,
    expires_in,
    ...(refresh_token ? { refresh_token } : {}),
    name: name.trim().slice(0, NAME_MAX),
    strut: strut.replace(/\/+$/, ""),
  };
}

// ── the box that asks ──────────────────────────────────────────────────

export type Started = { ok: true; url: string } | { ok: false; error: string };

/**
 * Connect: checks the address is another Stadeum, and where to send the
 * browser to allow it there. Anyone connects their own account there; only
 * an admin connects for everyone here.
 */
export async function startConnect(user: Pick<User, "id" | "actor" | "role">, typed: string, everyone: boolean): Promise<Started> {
  if (everyone && !isAdmin(user.role)) return { ok: false, error: "Only an admin can connect for everyone." };
  const origin = asOrigin(typed);
  if (!origin) return { ok: false, error: `No Stadeum at ${typed.trim().slice(0, NAME_MAX)}.` };
  if (origin === ownOrigin()) return { ok: false, error: "That's this Stadeum." };
  if (await db.peerLink.findFirst({ where: { origin, userId: everyone ? null : user.id } })) return { ok: false, error: "Already connected." };
  if (!(await lookUp(origin))) return { ok: false, error: `No Stadeum at ${hostOf(origin)}.` };

  const own = ownOrigin();
  const { state, nonce } = signState({ origin, actor: user.actor, everyone });
  const url = new URL(`${origin}/allow`);
  url.searchParams.set("client_id", own);
  url.searchParams.set("redirect_uri", `${own}${CALLBACK_PATH}`);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challengeOf(verifierFor(nonce)));
  url.searchParams.set("code_challenge_method", "S256");
  if (everyone) url.searchParams.set("for", "everyone");
  return { ok: true, url: url.toString() };
}

export type Finished = { ok: true } | { ok: false; status: number; message: string };

/**
 * The callback's work: the code traded for a token, the token into strut's
 * peer record (the box's) or under the person's actor (their own), the link
 * kept. `user` is the person the state was signed for.
 */
export async function finishConnect(state: LinkState, code: string, user: Pick<User, "id" | "actor">): Promise<Finished> {
  const host = hostOf(state.origin);
  const own = ownOrigin();
  let got: { status: number; data: unknown };
  try {
    got = await call(`${state.origin}${TOKEN_PATH}`, {
      grant_type: "authorization_code",
      code,
      client_id: own,
      redirect_uri: `${own}${CALLBACK_PATH}`,
      code_verifier: verifierFor(state.nonce),
    });
  } catch (err) {
    console.warn(`[stadeums] ${host}: the token route did not answer: ${err instanceof Error ? err.name : "error"}`);
    return { ok: false, status: 502, message: `${host} did not answer. Try again.` };
  }
  const token = got.status === 200 ? readToken(got.data, state.origin) : null;
  if (!token?.refresh_token) {
    console.warn(`[stadeums] ${host}: no token for the code (${got.status}${errorOf(got.data) ? `, ${errorOf(got.data)}` : ""})`);
    return { ok: false, status: 502, message: `${host} gave no token. Connect again.` };
  }
  const userId = state.everyone ? null : user.id;
  try {
    const peerId = await peerIdFor(state.origin);
    const peer = recordOf(state.origin, token.strut, token.name);
    if (userId) await putPersonToken(peerId, user.actor, token.access_token, peer);
    else await putPeer(peerId, { ...peer, token: token.access_token });
    const kept = {
      name: token.name,
      peerId,
      strutUrl: token.strut,
      refreshTokenEnc: encryptField("PeerLink.refreshToken", token.refresh_token),
      tokenExp: new Date(Date.now() + token.expires_in * 1000),
      renewedAt: null,
    };
    await db.$transaction(async (tx) => {
      const before = await tx.peerLink.findFirst({ where: { origin: state.origin, userId } });
      if (before) await tx.peerLink.update({ where: { id: before.id }, data: kept });
      else await tx.peerLink.create({ data: { origin: state.origin, userId, ...kept } });
    });
  } catch (err) {
    console.warn(`[stadeums] ${host}: the link was not kept: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
    return { ok: false, status: 502, message: "The link couldn't be saved. Try again." };
  }
  return { ok: true };
}

/** A person's own token into strut, under their actor; the record made first, with no box token, when strut has none for the peer. */
async function putPersonToken(peerId: string, actor: string, token: string, peer: ReturnType<typeof recordOf>): Promise<void> {
  if (await putPeerPerson(peerId, actor, token)) return;
  await putPeer(peerId, peer);
  if (!(await putPeerPerson(peerId, actor, token))) throw new Error(`strut has no peer ${peerId}`);
}

/**
 * Strut's peer id for a box: the one its links have, when it follows the
 * box's address; else from the address (idBase), numbered when another
 * peer has it.
 */
async function peerIdFor(origin: string): Promise<string> {
  const linked = await db.peerLink.findMany({ where: { origin }, select: { peerId: true }, orderBy: { createdAt: "asc" } });
  const kept = linked.find((l) => followsAddress(l.peerId, origin));
  if (kept) return kept.peerId;
  const base = idBase(origin);
  const links = await db.peerLink.findMany({ select: { peerId: true } });
  const taken = new Set([...(await listPeerIds()), ...links.map((l) => l.peerId)]);
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    if (!taken.has(id)) return id;
  }
}

/** A link with its person's actor, when it is someone's own. */
type Link = PeerLink & { user: Pick<User, "actor"> | null };

/**
 * Renews each link whose token ends within RENEW_WITHIN_MS, or whose peer
 * id doesn't follow its address (one named after its box, as links were
 * at first): the upkeep loop, every hour. `invalid_grant` means the other
 * box removed it, so the link goes, here and in strut. Anything else is
 * tried again next time.
 */
export async function renewLinks(now = Date.now()): Promise<void> {
  const links = await db.peerLink.findMany({ include: { user: { select: { actor: true } } }, orderBy: { createdAt: "asc" } });
  const due = links.filter((l) => l.tokenExp.getTime() < now + RENEW_WITHIN_MS || !followsAddress(l.peerId, l.origin));
  for (const link of due) {
    await renewLink(link).catch((err) =>
      console.warn(`[stadeums] ${hostOf(link.origin)}: not renewed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`),
    );
  }
}

async function renewLink(link: Link): Promise<void> {
  const { status, data } = await call(`${link.origin}${TOKEN_PATH}`, {
    grant_type: "refresh_token",
    refresh_token: decryptField("PeerLink.refreshToken", link.refreshTokenEnc),
    client_id: ownOrigin(),
  });
  if (status === 400 && errorOf(data) === "invalid_grant") {
    await dropFromStrut(link);
    await db.peerLink.deleteMany({ where: { id: link.id } });
    console.warn(`[stadeums] ${hostOf(link.origin)} removed the link: it is gone here too`);
    return;
  }
  const token = status === 200 ? readToken(data, link.origin) : null;
  if (!token) throw new Error(`the token route answered ${status}${errorOf(data) ? ` (${errorOf(data)})` : ""}`);
  // An id that doesn't follow the address moves: strut has no rename, so the token goes into the record
  // at the new id, and out of the old one, which goes with the last link on it.
  const peerId = await peerIdFor(link.origin);
  const peer = recordOf(link.origin, token.strut, token.name);
  if (link.user) {
    await putPersonToken(peerId, link.user.actor, token.access_token, peer);
    // The box's own link keeps the record's address; with none on it, a person's renewal follows a box that moved.
    const changed = peerId !== link.peerId || token.strut !== link.strutUrl || token.name !== link.name;
    if (changed && !(await db.peerLink.findFirst({ where: { peerId, userId: null } }))) await putPeer(peerId, peer);
  } else {
    await putPeer(peerId, { ...peer, token: token.access_token });
  }
  await db.peerLink.update({
    where: { id: link.id },
    data: { peerId, name: token.name, strutUrl: token.strut, tokenExp: new Date(Date.now() + token.expires_in * 1000), renewedAt: new Date() },
  });
  if (peerId !== link.peerId) {
    await dropFromStrut(link).catch((err) =>
      console.warn(`[stadeums] ${hostOf(link.origin)}: not taken out of @${link.peerId}: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`),
    );
    console.info(`[stadeums] ${hostOf(link.origin)}: @${link.peerId} is @${peerId} now`);
  }
}

/**
 * A link out of its record in strut, `link.peerId`. A person's own: their
 * token. The box's: the record's token, the record kept for the people who
 * hold their own. The last link on the record: the record, with every
 * token on it.
 */
async function dropFromStrut(link: Link): Promise<void> {
  const others = await db.peerLink.count({ where: { peerId: link.peerId, id: { not: link.id } } });
  if (!others) await deletePeer(link.peerId);
  else if (link.user) await deletePeerPerson(link.peerId, link.user.actor);
  else await putPeer(link.peerId, recordOf(link.origin, link.strutUrl, link.name));
}

/** The other box is told, best effort, so it drops the grant too. */
const revokeThere = (link: PeerLink) =>
  call(`${link.origin}${REVOKE_PATH}`, {
    token: decryptField("PeerLink.refreshToken", link.refreshTokenEnc),
    client_id: ownOrigin(),
  }).catch(() => undefined);

/**
 * Remove, here: strut forgets the token at once, and the other box drops
 * the grant. The box's link is an admin's to remove; a person's own, theirs.
 */
export async function removeLink(user: Pick<User, "id" | "role">, id: string): Promise<void> {
  const link = await db.peerLink.findUnique({ where: { id }, include: { user: { select: { actor: true } } } });
  if (!link || (link.userId ? link.userId !== user.id : !isAdmin(user.role))) return;
  await dropFromStrut(link);
  await db.peerLink.deleteMany({ where: { id } });
  await revokeThere(link);
}

/** A person's own links, read before they are removed here: their rows go with them. */
export const linksOf = (userId: string): Promise<Link[]> =>
  db.peerLink.findMany({ where: { userId }, include: { user: { select: { actor: true } } } });

/** After a person is removed: their tokens out of strut, and each other box told. */
export async function forgetLinks(links: Link[]): Promise<void> {
  for (const link of links) {
    await db.peerLink.deleteMany({ where: { id: link.id } });
    await dropFromStrut(link).catch((err) =>
      console.warn(`[stadeums] ${hostOf(link.origin)}: not removed from strut: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`),
    );
    await revokeThere(link);
  }
}

// ── the box that allows ────────────────────────────────────────────────

/** What `/allow` is asked: who asks, where its code goes, its state and challenge, and whether for everyone there. */
export interface AllowAsk {
  client: string;
  redirect: string;
  state: string;
  challenge: string;
  everyone: boolean;
}

/** `/allow`'s query, checked: an asking origin other than this box, its callback at the fixed path on it, a state and an S256 challenge. */
export function readAllowAsk(q: URLSearchParams): AllowAsk | null {
  const client = q.get("client_id") ?? "";
  if (asOrigin(client) !== client || client === ownOrigin()) return null;
  const redirect = q.get("redirect_uri");
  if (redirect !== `${client}${CALLBACK_PATH}`) return null;
  const state = q.get("state") ?? "";
  if (!state || state.length > 2000) return null;
  const challenge = q.get("code_challenge") ?? "";
  if (!/^[A-Za-z0-9_-]{43}$/.test(challenge) || q.get("code_challenge_method") !== "S256") return null;
  const asked = q.get("for");
  if (asked !== null && asked !== "everyone") return null;
  return { client, redirect, state, challenge, everyone: asked === "everyone" };
}

/** The query that asks it again: Allow posts it back. */
export function allowQuery(ask: AllowAsk): string {
  const q = new URLSearchParams({
    client_id: ask.client,
    redirect_uri: ask.redirect,
    state: ask.state,
    code_challenge: ask.challenge,
    code_challenge_method: "S256",
  });
  if (ask.everyone) q.set("for", "everyone");
  return q.toString();
}

/** Cancel: back to the asking box, which shows its own page again. */
export function cancelUrl(ask: AllowAsk): string {
  const url = new URL(ask.redirect);
  url.searchParams.set("error", "access_denied");
  url.searchParams.set("state", ask.state);
  return url.toString();
}

/**
 * Allow: a grant for the person, with a code good once for a minute, and
 * where the browser takes it. Only an admin allows: a person token reads
 * everything here, more than a member's own session opens
 * (plans/peering.md, Open, proposal 4). Null for anyone else.
 */
export async function allow(user: Pick<User, "id" | "role">, ask: AllowAsk, now = Date.now()): Promise<string | null> {
  if (!isAdmin(user.role)) return null;
  await db.peerGrant.deleteMany({ where: { refreshHash: null, codeExp: { lt: new Date(now) } } });
  const code = randomBytes(32).toString("base64url");
  await db.peerGrant.create({
    data: {
      clientOrigin: ask.client,
      redirectUri: ask.redirect,
      userId: user.id,
      everyone: ask.everyone,
      codeHash: sha256(code),
      codeExp: new Date(now + CODE_TTL_MS),
      codeChallenge: ask.challenge,
    },
  });
  const url = new URL(ask.redirect);
  url.searchParams.set("code", code);
  url.searchParams.set("state", ask.state);
  return url.toString();
}

/** The token route's answer: its status and JSON. */
export type Answer = { status: number; body: Record<string, unknown> };

const refused = (status: number, error: string): Answer => ({ status, body: { error } });
const INVALID_GRANT = refused(400, "invalid_grant");

const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * `POST /api/stadeums/token`, a form, OAuth's two grants: `authorization_code`
 * (the code, `client_id`, `redirect_uri`, `code_verifier`) and
 * `refresh_token` (it and `client_id`). Each answers a fresh person token
 * with its life and this box's name and strut; the first also the
 * credential that renews it. `invalid_grant` for a code or credential that
 * is unknown, spent, ended, another box's or a person's who is no longer an
 * admin: the asking box then drops the link.
 */
export async function token(form: URLSearchParams, now = Date.now()): Promise<Answer> {
  const client = form.get("client_id");
  if (!client) return refused(400, "invalid_request");
  const grantType = form.get("grant_type");
  if (grantType === "authorization_code") return exchangeCode(form, client, now);
  if (grantType === "refresh_token") return refresh(form, client, now);
  return refused(400, "unsupported_grant_type");
}

async function exchangeCode(form: URLSearchParams, client: string, now: number): Promise<Answer> {
  const code = form.get("code");
  const verifier = form.get("code_verifier");
  const redirect = form.get("redirect_uri");
  if (!code || !verifier || !redirect) return refused(400, "invalid_request");
  const grant = await db.peerGrant.findUnique({ where: { codeHash: sha256(code) }, include: { user: true } });
  if (!grant) return INVALID_GRANT;
  // Spent here, whatever follows: a code is good once.
  const spent = await db.peerGrant.updateMany({
    where: { id: grant.id, codeHash: grant.codeHash },
    data: { codeHash: null, codeExp: null, codeChallenge: null },
  });
  const good =
    spent.count === 1 &&
    !!grant.codeExp &&
    grant.codeExp.getTime() > now &&
    grant.clientOrigin === client &&
    grant.redirectUri === redirect &&
    !!grant.codeChallenge &&
    same(challengeOf(verifier), grant.codeChallenge) &&
    isAdmin(grant.user.role);
  if (!good) {
    await db.peerGrant.deleteMany({ where: { id: grant.id, refreshHash: null } });
    return INVALID_GRANT;
  }
  let minted: { token: string; exp: number };
  try {
    minted = await mintPersonToken(grant.user.actor, TOKEN_DAYS);
  } catch (err) {
    console.warn(`[stadeums] no person token for ${grant.user.actor}: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
    await db.peerGrant.deleteMany({ where: { id: grant.id } });
    return refused(503, "temporarily_unavailable");
  }
  const renewal = randomBytes(32).toString("base64url");
  await db.peerGrant.update({ where: { id: grant.id }, data: { refreshHash: sha256(renewal), renewedAt: new Date(now) } });
  // The asking box has one link for everyone, so a new grant for it replaces any before it. A person's
  // own are each their own: this box can't tell the people there apart, and one must not end another's.
  if (grant.everyone) {
    await db.peerGrant.deleteMany({ where: { clientOrigin: grant.clientOrigin, userId: grant.userId, everyone: true, id: { not: grant.id } } });
  }
  return { status: 200, body: answer(minted, now, renewal) };
}

async function refresh(form: URLSearchParams, client: string, now: number): Promise<Answer> {
  const renewal = form.get("refresh_token");
  if (!renewal) return refused(400, "invalid_request");
  const grant = await db.peerGrant.findUnique({ where: { refreshHash: sha256(renewal) }, include: { user: true } });
  if (!grant || grant.clientOrigin !== client) return INVALID_GRANT;
  if (!isAdmin(grant.user.role)) {
    await db.peerGrant.deleteMany({ where: { id: grant.id } });
    return INVALID_GRANT;
  }
  let minted: { token: string; exp: number };
  try {
    minted = await mintPersonToken(grant.user.actor, TOKEN_DAYS);
  } catch (err) {
    console.warn(`[stadeums] no person token for ${grant.user.actor}: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
    return refused(503, "temporarily_unavailable");
  }
  await db.peerGrant.update({ where: { id: grant.id }, data: { renewedAt: new Date(now) } });
  return { status: 200, body: answer(minted, now) };
}

const answer = (minted: { token: string; exp: number }, now: number, renewal?: string) => ({
  access_token: minted.token,
  token_type: "Bearer",
  expires_in: Math.max(1, Math.floor((minted.exp - now) / 1000)),
  ...(renewal ? { refresh_token: renewal } : {}),
  ...wellKnown(),
});

/** `POST /api/stadeums/revoke`: the asking box removed its link, so the grant goes. Says nothing either way. */
export async function revoke(form: URLSearchParams): Promise<void> {
  const renewal = form.get("token");
  const client = form.get("client_id");
  if (!renewal || !client) return;
  await db.peerGrant.deleteMany({ where: { refreshHash: sha256(renewal), clientOrigin: client } });
}

/** The boxes a person let work here as them. */
export const grantsOf = (userId: string) =>
  db.peerGrant.findMany({ where: { userId, refreshHash: { not: null } }, orderBy: { createdAt: "asc" } });

/** Remove, on the box that allowed: no new token, and the one out there ends within a day. */
export async function removeGrant(userId: string, id: string): Promise<void> {
  await db.peerGrant.deleteMany({ where: { id, userId } });
}
