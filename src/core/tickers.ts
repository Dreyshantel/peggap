// Map a tokenized stock to the real-world ticker it tracks.

export type TickerMapping =
  | { ok: true; ticker: string }
  | { ok: false; reason: string };

/** Tokens with no comparable USD share price. */
const NO_REFERENCE: Record<string, string> = {
  "spacex-xstocks": "SpaceX is private (pre-IPO): there is no public share price to compare with.",
  "anthropic-xstock": "Anthropic is private (pre-IPO): there is no public share price to compare with.",
  "sk-hynix-xstock": "SK hynix trades in Korea in KRW, so a USD premium would mostly measure FX.",
  "aia-xstock": "AIA trades in Hong Kong in HKD, so a USD premium would mostly measure FX.",
};

/** Symbols whose ticker is not simply the token symbol minus the trailing "x". */
const OVERRIDES: Record<string, string> = {};

export function mapTicker(coinId: string, symbol: string): TickerMapping {
  const reason = NO_REFERENCE[coinId];
  if (reason) return { ok: false, reason };
  const override = OVERRIDES[coinId];
  if (override) return { ok: true, ticker: override };

  const s = symbol.trim();
  if (!/x$/i.test(s) || s.length < 2) {
    return { ok: false, reason: `Can't tell which stock "${symbol}" tracks.` };
  }
  // xStock symbols are the ticker plus "x"; Yahoo writes share classes with "-" (BRK.B -> BRK-B).
  const ticker = s.slice(0, -1).toUpperCase().replace(/\./g, "-");
  return { ok: true, ticker };
}
