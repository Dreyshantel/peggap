import { describe, expect, it } from "vitest";
import { nyDate, usSession, usTradingPeriods } from "../src/core/market.ts";

const at = (iso: string) => Math.floor(Date.parse(iso) / 1000);

describe("US market calendar", () => {
  it("knows the New York date and offset across DST", () => {
    expect(nyDate(at("2026-12-04T05:57:00Z"))).toMatchObject({ date: "2026-12-04", offsetMin: -300 });
    expect(nyDate(at("2026-07-15T15:00:00Z"))).toMatchObject({ date: "2026-07-15", offsetMin: -240 });
  });

  it("classifies a normal winter weekday (EST)", () => {
    // Thu 3 Dec 2026: 9:30 ET = 14:30 UTC, 16:00 ET = 21:00 UTC
    expect(usSession(at("2026-12-03T08:59:00Z"))).toBe("closed");
    expect(usSession(at("2026-12-03T09:00:00Z"))).toBe("pre");
    expect(usSession(at("2026-12-03T14:30:00Z"))).toBe("open");
    expect(usSession(at("2026-12-03T20:59:00Z"))).toBe("open");
    expect(usSession(at("2026-12-03T21:00:00Z"))).toBe("post");
    expect(usSession(at("2026-12-04T01:00:00Z"))).toBe("closed");
  });

  it("follows daylight saving time (EDT)", () => {
    expect(usSession(at("2026-07-15T13:30:00Z"))).toBe("open");
    expect(usSession(at("2026-07-15T13:29:00Z"))).toBe("pre");
  });

  it("is closed on weekends and holidays", () => {
    expect(usSession(at("2026-12-05T17:00:00Z"))).toBe("closed"); // Saturday
    expect(usSession(at("2026-12-25T17:00:00Z"))).toBe("closed"); // Christmas
    expect(usTradingPeriods(at("2026-11-26T17:00:00Z"))).toBeNull(); // Thanksgiving
  });

  it("closes early on Christmas Eve", () => {
    expect(usSession(at("2026-12-24T17:59:00Z"))).toBe("open"); // 12:59 ET
    expect(usSession(at("2026-12-24T18:00:00Z"))).toBe("post"); // 13:00 ET
  });
});
