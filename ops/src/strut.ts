/**
 * ops's strut client: the health check (strut `specs/API.md` §8), asked
 * from inside strut's container with the key it has there. ops shares no
 * network with strut (docs/stack-spec.md, "Networks") and holds none of its
 * keys. ops never drains strut: a restart cuts the runs it has going, and
 * strut resumes them when it starts.
 */

export interface StrutHealth {
  ok: boolean;
  /** Present only when the key was accepted. */
  workspace?: { backend: string };
}

export interface StrutApi {
  health(): Promise<StrutHealth>;
}

/** Run in strut's own shell: the key is the container's. */
const HEALTH = 'wget -qO- -T 10 -t 1 --header="Authorization: Bearer $STRUT_API_KEY" http://127.0.0.1:3000/health';

export class Strut implements StrutApi {
  /** `inside`: run a shell line in strut's container, and answer what it prints. */
  constructor(private readonly inside: (script: string) => Promise<string>) {}

  async health(): Promise<StrutHealth> {
    return JSON.parse(await this.inside(HEALTH)) as StrutHealth;
  }
}
