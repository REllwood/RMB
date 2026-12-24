import { describe, expect, it } from "vitest";

import { presetOptions, presetRange, type Preset } from "@/features/reports/periods";

const at = (date: string) => new Date(`${date}T10:00:00`);
const range = (preset: Preset, yearStart: number, today: string) => {
  const { from, to } = presetRange(preset, yearStart, at(today));
  return [from, to];
};

describe("report periods", () => {
  it("follows an Australian financial year across the calendar year", () => {
    expect(range("this-year", 7, "2026-12-24")).toEqual(["2026-07-01", "2026-12-24"]);
    expect(range("this-year", 7, "2027-03-05")).toEqual(["2026-07-01", "2027-03-05"]);
    expect(range("last-year", 7, "2026-12-24")).toEqual(["2025-07-01", "2026-06-30"]);
    expect(range("this-year", 7, "2026-07-01")).toEqual(["2026-07-01", "2026-07-01"]);
    expect(range("last-year", 7, "2026-06-30")).toEqual(["2024-07-01", "2025-06-30"]);
  });

  it("gives whole quarters, including back over New Year", () => {
    expect(range("this-quarter", 7, "2026-12-24")).toEqual(["2026-10-01", "2026-12-24"]);
    expect(range("last-quarter", 7, "2026-12-24")).toEqual(["2026-07-01", "2026-09-30"]);
    expect(range("last-quarter", 7, "2027-02-10")).toEqual(["2026-10-01", "2026-12-31"]);
    expect(range("last-quarter", 1, "2026-06-15")).toEqual(["2026-01-01", "2026-03-31"]);
    // A year starting in February has quarters starting in February, May, August and November.
    expect(range("this-quarter", 2, "2027-01-20")).toEqual(["2026-11-01", "2027-01-20"]);
    expect(range("last-quarter", 2, "2027-01-20")).toEqual(["2026-08-01", "2026-10-31"]);
  });

  it("handles month ends", () => {
    expect(range("last-month", 1, "2028-03-31")).toEqual(["2028-02-01", "2028-02-29"]);
    expect(range("last-month", 1, "2027-01-31")).toEqual(["2026-12-01", "2026-12-31"]);
    expect(range("this-month", 1, "2026-05-31")).toEqual(["2026-05-01", "2026-05-31"]);
    expect(range("all-time", 7, "2026-05-31")).toEqual([null, null]);
  });

  it("calls a calendar year just a year", () => {
    expect(presetOptions(1).map(([, label]) => label)).toContain("This year");
    expect(presetOptions(7).map(([, label]) => label)).toContain("This financial year");
  });

  it("never leaves a gap between last period and this one, for any financial year", () => {
    const nextDay = (d: string) => {
      const n = new Date(`${d}T12:00:00`);
      n.setDate(n.getDate() + 1);
      return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
    };
    for (let start = 1; start <= 12; start++)
      for (let month = 1; month <= 12; month++) {
        const today = `2026-${String(month).padStart(2, "0")}-17`;
        for (const unit of ["month", "quarter", "year"] as const) {
          const [, lastEnd] = range(`last-${unit}`, start, today);
          const [thisStart] = range(`this-${unit}`, start, today);
          expect(nextDay(lastEnd!), `${unit} from ${start} on ${today}`).toBe(thisStart);
        }
      }
  });
});
