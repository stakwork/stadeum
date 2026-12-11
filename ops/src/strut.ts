/**
 * ops's strut client: the health check (strut `specs/API.md` §8), with
 * strut's admin key (STRUT_API_KEY) as Bearer. ops never drains strut: a restart cuts the runs
 * it has going, and strut resumes them when it starts.
 */

export interface StrutHealth {
  ok: boolean;
  /** Present only when the key was accepted. */
  workspace?: { backend: string };
}

export interface StrutApi {
  health(): Promise<StrutHealth>;
}

export class StrutHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "StrutHttpError";
  }
}

const TIMEOUT_MS = 10_000;

export class Strut implements StrutApi {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async health(): Promise<StrutHealth> {
    const res = await this.fetchImpl(`${this.baseUrl}/health`, {
      headers: { Authorization: `Bearer ${this.token}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      const text = (await res.text().catch(() => "")).slice(0, 200);
      throw new StrutHttpError(res.status, `GET /health returned ${res.status}${text ? `: ${text}` : ""}`);
    }
    return (await res.json()) as StrutHealth;
  }
}
