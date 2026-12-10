// Keeps a free Render instance from going to sleep: Render spins a free web
// service down after 15 minutes without inbound traffic, and the next visitor
// then waits about a minute. A request to our own public URL every 10 minutes
// counts as traffic. It stops after `until` so the instance doesn't use a whole
// month of Render's 750 free instance hours, which are shared across services.

export interface KeepAwake {
  /** Public base URL to ping; Render sets RENDER_EXTERNAL_URL. */
  url: string | undefined;
  /** Stop pinging after this time (ms since epoch); null = never. */
  until: number | null;
}

export const KEEP_AWAKE_EVERY_MS = 10 * 60_000;

export function startKeepAwake(
  cfg: KeepAwake,
  log: { info(msg: string): void; warn(msg: string): void },
  deps: { fetch?: typeof fetch; now?: () => number; every?: number } = {},
): (() => void) | null {
  const { url, until } = cfg;
  const now = deps.now ?? Date.now;
  if (!url || (until !== null && now() >= until)) return null;
  const doFetch = deps.fetch ?? fetch;
  const target = `${url.replace(/\/+$/, "")}/api/health`;
  const timer = setInterval(async () => {
    if (until !== null && now() >= until) {
      clearInterval(timer);
      log.info("keep-awake: end date reached, letting the instance sleep");
      return;
    }
    try {
      const res = await doFetch(target, { signal: AbortSignal.timeout(20_000) });
      if (!res.ok) log.warn(`keep-awake: ${target} answered ${res.status}`);
    } catch (e) {
      log.warn(`keep-awake: ${target} failed: ${(e as Error).message}`);
    }
  }, deps.every ?? KEEP_AWAKE_EVERY_MS);
  timer.unref?.();
  log.info(`keep-awake: pinging ${target} every ${Math.round((deps.every ?? KEEP_AWAKE_EVERY_MS) / 60_000)} min${until === null ? "" : ` until ${new Date(until).toISOString()}`}`);
  return () => clearInterval(timer);
}

/** KEEP_AWAKE_UNTIL: an ISO date or time, "never", or "off". Default: 23 Dec 2026 (UTC). */
export function parseKeepAwake(env: NodeJS.ProcessEnv): KeepAwake {
  const raw = (env.KEEP_AWAKE_UNTIL ?? "2026-12-23T23:59:59Z").trim().toLowerCase();
  const url = env.KEEP_AWAKE_URL?.trim() || env.RENDER_EXTERNAL_URL?.trim() || undefined;
  if (raw === "off" || raw === "false") return { url: undefined, until: null };
  if (raw === "never") return { url, until: null };
  const t = Date.parse(raw.toUpperCase());
  return { url, until: Number.isFinite(t) ? t : Date.parse("2026-12-23T23:59:59Z") };
}
