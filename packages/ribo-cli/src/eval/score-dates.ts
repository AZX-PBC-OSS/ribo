/**
 * @file The calendar-date fold's parser: the fixed, documented set of forms a
 * `format: "date"` string leaf's values may be written in, and the canonical
 * form two same-date values compare under.
 *
 * The forms are exactly:
 *
 * - ISO — `YYYY-MM-DD`;
 * - English month names, full or three-letter, either side of the day —
 *   `Jun 12, 2026` and `12 June 2026` alike;
 * - slash numeric `M/D/Y` — one or two digits per field — read in the corpus
 *   manifest's declared order, `month-first` by default, `day-first` when the
 *   manifest says so.
 *
 * A two-digit year is a fixed pivot, never a guess: `00`–`68` read as
 * `2000`–`2068`, `69`–`99` as `1969`–`1999`. Days are validated against the
 * real calendar — month length and leap years — by arithmetic, never
 * `Date.parse`, whose acceptance is implementation-defined and whose parsing
 * is timezone-dependent. A value that parses under no form is returned as
 * undefined, and the caller falls back to the plain string fold.
 * @category Eval
 */

/** The English month names, full and three-letter, case-insensitive. */
const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
] as const;

/** A month's name or three-letter head, as the parser accepts it. */
const monthFromName = (name: string): number | undefined => {
  const folded = name.toLowerCase().replace(/\.$/u, "");
  const index = MONTHS.findIndex((month) => month === folded || month.slice(0, 3) === folded);
  return index === -1 ? undefined : index + 1;
};

/** The two-digit-year pivot: below it the year reads as 21st-century. */
const TWO_DIGIT_PIVOT = 69;

/** Expand a parsed year: a two-digit year follows the fixed pivot rule. */
const expandYear = (year: number): number =>
  year < 100 ? (year <= TWO_DIGIT_PIVOT ? 2000 + year : 1900 + year) : year;

/** Is this year a leap year, by the Gregorian rule alone? */
const isLeap = (year: number): boolean => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

/** The real length of a month, for calendar validation. */
const daysInMonth = (year: number, month: number): number => {
  if (month === 2) return isLeap(year) ? 29 : 28;
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
  return 31;
};

/** A year, month and day triple as the parser reads it, before canonicalising. */
interface DateFields {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

/** Validate a triple against the real calendar; undefined when it names no date. */
const calendarDate = (fields: DateFields): DateFields | undefined => {
  const { year, month, day } = fields;
  if (year < 1 || year > 9999) return undefined;
  if (month < 1 || month > 12) return undefined;
  if (day < 1 || day > daysInMonth(year, month)) return undefined;
  return fields;
};

/**
 * Parse one date value into year, month and day, under the manifest's declared
 * numeric order.
 * @param text - The value to parse.
 * @param order - The order numeric slash dates read in.
 * @returns The fields, or undefined when the value parses under no form.
 * @category Eval
 */
export function parseCalendarDate(
  text: string,
  order: "month-first" | "day-first",
): DateFields | undefined {
  const trimmed = text.trim();

  // ISO: YYYY-MM-DD.
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(trimmed);
  if (iso !== null) {
    return calendarDate({
      year: Number(iso[1]),
      month: Number(iso[2]),
      day: Number(iso[3]),
    });
  }

  // Slash numeric: M/D/Y, in the manifest's declared order.
  const numeric = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/u.exec(trimmed);
  if (numeric !== null) {
    const first = Number(numeric[1]);
    const second = Number(numeric[2]);
    const year = expandYear(Number(numeric[3]));
    return calendarDate(
      order === "day-first"
        ? { year, month: second, day: first }
        : { year, month: first, day: second },
    );
  }

  // English month names, either side of the day: "Jun 12, 2026", "12 June 2026".
  const nameFirst = /^([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{2}|\d{4})$/u.exec(trimmed);
  if (nameFirst !== null) {
    const month = monthFromName(nameFirst[1]!);
    if (month !== undefined) {
      return calendarDate({
        year: expandYear(Number(nameFirst[3])),
        month,
        day: Number(nameFirst[2]),
      });
    }
  }
  const dayFirst = /^(\d{1,2})\s+([A-Za-z]+)\.?,?\s+(\d{2}|\d{4})$/u.exec(trimmed);
  if (dayFirst !== null) {
    const month = monthFromName(dayFirst[2]!);
    if (month !== undefined) {
      return calendarDate({
        year: expandYear(Number(dayFirst[3])),
        month,
        day: Number(dayFirst[1]),
      });
    }
  }

  return undefined;
}

/** Zero-pad to two digits for the canonical form. */
const pad2 = (value: number): string => String(value).padStart(2, "0");

/**
 * The canonical form two same-date values compare under.
 * @param fields - The parsed fields.
 * @returns The canonical `YYYY-MM-DD` text.
 */
const canonical = (fields: DateFields): string =>
  `${String(fields.year).padStart(4, "0")}-${pad2(fields.month)}-${pad2(fields.day)}`;

/**
 * Do two values name the same calendar date, when both parse?
 *
 * A value that parses under no form yields undefined — the caller falls back
 * to the plain folds rather than calling an unparseable value the same as
 * anything.
 * @param left - The first value.
 * @param right - The second value.
 * @param order - The order numeric slash dates read in.
 * @returns The comparison's outcome, or undefined when either side does not parse.
 * @category Eval
 */
export function sameCalendarDate(
  left: string,
  right: string,
  order: "month-first" | "day-first",
): boolean | undefined {
  const leftDate = parseCalendarDate(left, order);
  if (leftDate === undefined) return undefined;
  const rightDate = parseCalendarDate(right, order);
  if (rightDate === undefined) return undefined;
  return canonical(leftDate) === canonical(rightDate);
}
