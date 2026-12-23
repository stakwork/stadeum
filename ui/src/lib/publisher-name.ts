import { env, hostName } from "@/lib/env";
import { PUBLISHER_NAME_RE } from "@/lib/publishing";
import { getPublisher, setPublisherName } from "@/lib/strut/client";

/**
 * A box has a publisher name from its first minutes: its own name, the one
 * it was given at setup. So the first thing made here can be named under
 * it (`peel/contract-review`), a package from the start that another
 * Stadeum can follow with no rename (strut's package homes, Decided 19 and
 * 20). Upkeep names a box that has none, a new one or one set up before
 * this; a name strut has is never changed here. An admin changes it on the
 * Publishing page (`nameBox`), as before.
 */

/**
 * The publisher name a box is given: the first part of its address (`peel`
 * for https://peel.stadeum.ai), made to fit strut's rule (`PUBLISHER_NAME`:
 * a letter first, then lowercase letters, digits and hyphens, at most 64).
 * None for an IP address or a bare `localhost`, which no one named.
 */
export function givenPublisherName(url: string): string | undefined {
  const host = hostName(url)?.toLowerCase();
  if (!host || host === "localhost") return undefined;
  const name = host
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .slice(0, 64);
  return PUBLISHER_NAME_RE.test(name) ? name : undefined;
}

/**
 * Name the box in strut when it has no name yet: `PUT /publisher { name }`,
 * which mints the publisher key first when there is none. True once nothing
 * is left to do (named before, named now, or no name to give); throws when
 * strut doesn't answer, for upkeep to try again.
 */
export async function namePublisher(url = env.publicUrl()): Promise<boolean> {
  const name = givenPublisherName(url);
  if (!name) return true;
  const publisher = await getPublisher();
  if (publisher?.name) return true;
  await setPublisherName(name);
  console.info(`[upkeep] the box's publisher name: ${name}`);
  return true;
}
