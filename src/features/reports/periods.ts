/** Report periods, worked out from the month the business's financial year starts in. */

export type Preset =
  | "this-month"
  | "last-month"
  | "this-quarter"
  | "last-quarter"
  | "this-year"
  | "last-year"
  | "all-time"
  | "custom";

/** Inclusive local dates (YYYY-MM-DD); a null bound is open. */
export type Range = { from: string | null; to: string | null };

function iso(year: number, month: number, day: number): string {
  // `Date` carries months outside 0–11 and day 0 into the neighbouring month.
  const d = new Date(year, month, day);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** `months` whole months from `month` (0-based, may be out of range). */
function span(year: number, month: number, months: number): Range {
  return { from: iso(year, month, 1), to: iso(year, month + months, 0) };
}

/**
 * The dates a preset covers. `yearStart` is the financial year's first month (1–12); quarters are
 * the four quarters of that year. A period that hasn't finished ends today.
 */
export function presetRange(preset: Preset, yearStart: number, now = new Date()): Range {
  const year = now.getFullYear();
  const month = now.getMonth();
  const monthsIntoYear = (month - (yearStart - 1) + 12) % 12;
  const quarter = month - (monthsIntoYear % 3);
  const toDate = (range: Range): Range => ({
    from: range.from,
    to: iso(year, month, now.getDate()),
  });
  switch (preset) {
    case "this-month":
      return toDate(span(year, month, 1));
    case "last-month":
      return span(year, month - 1, 1);
    case "this-quarter":
      return toDate(span(year, quarter, 3));
    case "last-quarter":
      return span(year, quarter - 3, 3);
    case "this-year":
      return toDate(span(year, month - monthsIntoYear, 12));
    case "last-year":
      return span(year, month - monthsIntoYear - 12, 12);
    default:
      return { from: null, to: null };
  }
}

/** The presets to offer; a year that isn't the calendar year is called what it is. */
export function presetOptions(yearStart: number): ReadonlyArray<readonly [Preset, string]> {
  const year = yearStart === 1 ? "year" : "financial year";
  return [
    ["this-month", "This month"],
    ["last-month", "Last month"],
    ["this-quarter", "This quarter"],
    ["last-quarter", "Last quarter"],
    ["this-year", `This ${year}`],
    ["last-year", `Last ${year}`],
    ["all-time", "All time"],
    ["custom", "Custom dates…"],
  ];
}

/** Month names in the user's language, January first. */
export const MONTHS: readonly string[] = Array.from({ length: 12 }, (_, m) =>
  new Intl.DateTimeFormat(undefined, { month: "long" }).format(new Date(2026, m, 1)),
);

/** "1 July 2026 to 30 June 2027", in the user's own date style. */
export function describeRange({ from, to }: Range): string {
  const show = (date: string) =>
    new Intl.DateTimeFormat(undefined, { dateStyle: "long" }).format(new Date(`${date}T00:00:00`));
  if (from && to) return from === to ? show(from) : `${show(from)} to ${show(to)}`;
  if (from) return `From ${show(from)}`;
  if (to) return `Up to ${show(to)}`;
  return "Everything";
}
