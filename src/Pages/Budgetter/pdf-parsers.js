// Pure statement-PDF parsing — Canadian Tire / Triangle Mastercard, TD,
// American Express, Tangerine's credit card and Kawartha's bank accounts. Takes the *text lines* already extracted from the PDF
// (see pdf-extract.js, kept separate so this stays unit-testable without
// pdf.js) and returns the same {postedDate, merchantRaw, amountCents} rows
// the CSV path produces. Verified against a real July 2026 Triangle
// statement. Nothing here is trusted by the server — /api/budget/upload
// re-validates every field.
//
// Triangle layout notes the state machine below encodes:
// - Transactions live under "Payments received", "Purchases", "Interest
//   charges" (and, on some statements, "Cash transactions"/"Fees") section
//   headings, each closed by a "Total …" line carrying a stated total we
//   can cross-check against the rows we parsed.
// - A row is "Jun 06  Jun 08  COSTCO WHOLESALE W591  119.83" — transaction
//   date, posting date, description, amount. No year anywhere on the row;
//   it's inferred from the "For the period: … to …" line (handles the
//   Dec→Jan statement that spans two years).
// - Long descriptions wrap ("COSTCO WHOLESALE W591" / "PETERBOROUGH ON"),
//   sometimes with the amount on the first visual line, sometimes the last.
// - "Details of your Sport Chek store purchases" re-itemizes rows already
//   counted under Purchases and must be skipped, as must the per-rate table
//   under "Details of your interest charges" (its first row starts with the
//   word "Purchases" — the section-start matches below are exact-match to
//   avoid tripping on it).
import { parseAmountToCents, previewMerchant } from "./parsers";

const MONTH_NUM = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};
const MONTH_RE = "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)";
// Dollar amounts always carry cents on this statement; requiring the ".dd"
// keeps reference numbers ("STEAMGAMES.COM 4259522") out of the amount slot.
const AMOUNT_RE = "(-?\\(?\\$?[\\d,]{1,10}\\.\\d{2}\\)?)";

const PERIOD_SPAN = `([a-z]+)\\s+(\\d{1,2}),?\\s*(\\d{4})\\s+to\\s+([a-z]+)\\s+(\\d{1,2}),?\\s*(\\d{4})`;
// Triangle: "For the period: June 5, 2026 to July 4, 2026"
const PERIOD_RE = new RegExp(`for the period:?\\s*${PERIOD_SPAN}`, "i");
// TD: "STATEMENT PERIOD: May 28, 2026 to June 29, 2026" — also the marker
// that distinguishes a TD statement from a Triangle one.
const TD_PERIOD_RE = new RegExp(`statement period:?\\s*${PERIOD_SPAN}`, "i");
const STATEMENT_DATE_RE = /statement date:?\s*([a-z]+)\s+(\d{1,2}),?\s*(\d{4})/i;

const pad2 = (n) => String(n).padStart(2, "0");
const isoDate = (year, month, day) => `${year}-${pad2(month)}-${pad2(day)}`;

// ---- whose statement is this? ----
//
// Every parser also says which account the statement belongs to: bank, kind,
// product ("Cobalt"), the last four of the number, and the name printed on
// it. That is what lets a pile of files find their own accounts (see
// Upload/match.js). All of it is optional: a missing piece only means the
// match falls back to a weaker clue.
const firstMatch = (texts, re) => {
  for (const t of texts) {
    const m = t.match(re);
    if (m) return m;
  }
  return null;
};
// "5446 12XX XXXX 5678", "4520-XXXX-XXXX-5678"
const MASKED_CARD_RE = /\b\d{4}[ -]?[\dX*]{4}[ -]?[X*]{4}[ -]?(\d{4})\b/i;

const periodFromSpan = (m) => {
  const sm = MONTH_NUM[m[1].slice(0, 3).toLowerCase()];
  const em = MONTH_NUM[m[4].slice(0, 3).toLowerCase()];
  if (!sm || !em) return null;
  return {
    startMonth: sm, startYear: Number(m[3]),
    endMonth: em, endYear: Number(m[6]),
    startDate: isoDate(m[3], sm, m[2]),
    endDate: isoDate(m[6], em, m[5]),
    label: `${m[1]} ${m[2]}, ${m[3]} – ${m[4]} ${m[5]}, ${m[6]}`,
  };
};

// Full row: both dates + description + the first amount-shaped token.
// Anything after the amount is ignored — pdf text extraction can merge the
// page's right-hand info column onto the same visual line.
const TX_FULL = new RegExp(
  `^${MONTH_RE}\\.?\\s+(\\d{1,2})\\s+${MONTH_RE}\\.?\\s+(\\d{1,2})\\s+(.+?)\\s+${AMOUNT_RE}(?:\\s|$)`,
  "i"
);
// Row start whose amount landed on the wrapped line below.
const TX_START = new RegExp(
  `^${MONTH_RE}\\.?\\s+(\\d{1,2})\\s+${MONTH_RE}\\.?\\s+(\\d{1,2})\\s+(\\S.*?)$`,
  "i"
);
const AMOUNT_TAIL = new RegExp(`^(.*?)\\s*${AMOUNT_RE}$`, "i");

// Exact-ish matches on purpose — see layout notes above. A section that runs
// over a page starts again there as "Purchases (continued)".
const SECTION_STARTS = [
  [/^payments received\b/i, "payments"],
  [/^purchases(\s*-\s*card\b.*)?(\s*\(continued\))?$/i, "purchases"],
  [/^interest charges(\s*\(continued\))?$/i, "interest"],
  [/^cash (transactions|advances)(\s*\(continued\))?$/i, "cash"],
  [/^fees(\s*\(continued\))?$/i, "fees"],
];

// The info column can share a heading's line too ("Interest charges" + "of
// Mastercard International Incorporated."), so the leftmost cell is tried on
// its own. Not when a figure follows: that's a summary or rate table.
const sectionStart = (text, cells) =>
  SECTION_STARTS.find(
    ([re]) =>
      re.test(text) || (cells.length > 1 && re.test(cells[0]) && !/^[-$(\d]/.test(cells[1]))
  );
const SECTION_EXIT = /^(details of your|other details|ways to pay|information about|triangle rewards)/i;
const TOTAL_RE = new RegExp(
  `^total\\s+(payments received|purchases|interest charges|cash transactions|cash advances|fees)\\b.*?${AMOUNT_RE}(?:\\s|$)`,
  "i"
);
const TOTAL_SECTION = {
  "payments received": "payments",
  purchases: "purchases",
  "interest charges": "interest",
  "cash transactions": "cash",
  "cash advances": "cash",
  fees: "fees",
};

// Wrapped-description fragments are short and printed in caps ("PETERBOROUGH
// ON", "WA"); the info-column prose that can share a visual line is neither.
const CONTINUATION_RE = /^[A-Z0-9][A-Z0-9 &#'.,*/()-]{0,39}$/;
const CONTINUATION_STOP = /^(transaction|posting|amount|account number|page \d)/i;

const cleanLine = (s) =>
  String(s || "")
    .replace(/ /g, " ") // non-breaking spaces from pdf text extraction
    .replace(/\s?\.{2,}\s?/g, " ") // dotted leader rules between table cells
    .replace(/\s+/g, " ")
    .trim();

function parsePeriod(texts) {
  for (const t of texts) {
    const m = t.match(PERIOD_RE);
    if (m) {
      const period = periodFromSpan(m);
      if (period) return period;
    }
  }
  // Older statements sometimes only carry "Statement date: July 4, 2026" —
  // treat it as the period end and assume a one-month window behind it.
  for (const t of texts) {
    const m = t.match(STATEMENT_DATE_RE);
    if (m) {
      const em = MONTH_NUM[m[1].slice(0, 3).toLowerCase()];
      if (!em) continue;
      const endYear = Number(m[3]);
      const startMonth = em === 1 ? 12 : em - 1;
      return {
        startMonth, startYear: em === 1 ? endYear - 1 : endYear,
        endMonth: em, endYear,
        startDate: null, // only the end is printed, so the start isn't known
        endDate: isoDate(endYear, em, m[2]),
        label: `statement dated ${m[1]} ${m[2]}, ${m[3]}`,
      };
    }
  }
  return null;
}

/**
 * Rows print no year, so borrow it from the statement period. Same-year
 * periods are trivial; a Dec→Jan statement assigns Jul–Dec transaction
 * months to the start year and Jan–Jun to the end year (a period never
 * spans more than ~2 months, so "which side of new year" is unambiguous).
 */
function yearFor(month, period) {
  if (period.startYear === period.endYear) return period.startYear;
  return month >= 7 ? period.startYear : period.endYear;
}

function makeRow(monthName, dayStr, desc, amountToken, period) {
  const month = MONTH_NUM[monthName.slice(0, 3).toLowerCase()];
  const day = Number(dayStr);
  if (!month || day < 1 || day > 31) return null;
  const amountCents = parseAmountToCents(amountToken);
  if (amountCents == null || amountCents === 0) return null;
  const merchantRaw = desc.trim();
  if (!merchantRaw) return null;
  return {
    postedDate: `${yearFor(month, period)}-${pad2(month)}-${pad2(day)}`,
    merchantRaw,
    amountCents,
    _preview: previewMerchant(merchantRaw),
  };
}

/**
 * Parse a Triangle/Canadian Tire statement from extracted PDF lines.
 * `lines` entries are either plain strings (tests) or {text, segments}
 * objects from pdf-extract.js — segments[0] is the leftmost run of text on
 * the visual line, used to keep wrapped-description handling from swallowing
 * the page's right-hand info column.
 *
 * Returns { ok:true, rows, period, checks, sections } or { ok:false, error }.
 * `checks` compares each section's stated "Total …" against the sum of the
 * rows we actually parsed — surfaced in the UI so a layout drift can never
 * silently import garbage.
 */
export function parseTriangleStatement(lines) {
  const norm = lines.map((l) =>
    typeof l === "string"
      ? { text: cleanLine(l), first: cleanLine(l), firstX: null, cells: [] }
      : {
          text: cleanLine(l.text),
          first: cleanLine(l.segments?.[0]?.text ?? l.text),
          firstX: l.segments?.[0]?.x ?? null,
          cells: (l.segments || []).map((s) => cleanLine(s.text)),
        }
  );

  const period = parsePeriod(norm.map((l) => l.text));
  if (!period) {
    return {
      ok: false,
      error:
        "Couldn't find the statement period in this PDF — it doesn't look like a Canadian Tire (Triangle) statement.",
    };
  }

  const rows = [];
  const sums = {};
  const stated = {};
  let section = null;
  let lastRow = null; // last emitted row, still eligible for a wrapped line
  let lastRowJoins = 0;
  let openRow = null; // dates+description seen, amount expected on next line
  let tableX = null; // left edge of the transaction table, learned from rows

  for (const { text, first, firstX, cells } of norm) {
    if (!text) continue;

    // The page's right-hand info column interleaves its own lines *between*
    // a row and its wrapped description fragment. Once we know where the
    // table's left edge is, lines that start far to its right are that
    // column — skip them without disturbing continuation state. (On the real
    // statement the table starts at x≈47, wrapped fragments at x≈128, and
    // the info column at x≈383.)
    if (tableX != null && firstX != null && firstX > tableX + 250) continue;

    const total = text.match(TOTAL_RE);
    if (total) {
      stated[TOTAL_SECTION[total[1].toLowerCase()]] = parseAmountToCents(total[2]);
      section = null;
      lastRow = openRow = null;
      continue;
    }

    const start = sectionStart(text, cells);
    if (start) {
      section = start[1];
      lastRow = openRow = null;
      continue;
    }

    if (SECTION_EXIT.test(text)) {
      section = null;
      lastRow = openRow = null;
      continue;
    }

    if (!section) continue;

    const full = text.match(TX_FULL);
    if (full) {
      const row = makeRow(full[1], full[2], full[5], full[6], period);
      if (row) {
        rows.push(row);
        sums[section] = (sums[section] || 0) + row.amountCents;
        lastRow = row;
        lastRowJoins = 0;
        if (firstX != null) tableX = firstX;
      } else {
        lastRow = null;
      }
      openRow = null;
      continue;
    }

    // Dates with no amount on the line: the description wrapped and the
    // amount prints beside its continuation below.
    const startOnly = text.match(TX_START);
    if (startOnly) {
      openRow = { monthName: startOnly[1], day: startOnly[2], desc: startOnly[5] };
      lastRow = null;
      if (firstX != null) tableX = firstX;
      continue;
    }

    if (openRow) {
      const tail = text.match(AMOUNT_TAIL);
      const fragment = tail ? tail[1] : null;
      if (tail && (fragment === "" || CONTINUATION_RE.test(fragment))) {
        const desc = `${openRow.desc} ${fragment}`.trim();
        const row = makeRow(openRow.monthName, openRow.day, desc, tail[2], period);
        if (row) {
          rows.push(row);
          sums[section] = (sums[section] || 0) + row.amountCents;
          lastRow = row;
          lastRowJoins = 0;
        }
        openRow = null;
        continue;
      }
      openRow = null;
    }

    // Wrapped continuation of the previous row's description. Judged on the
    // line's leftmost segment only, and capped at two joins, so stray page
    // furniture can't keep accreting onto a merchant name.
    if (
      lastRow &&
      lastRowJoins < 2 &&
      first &&
      CONTINUATION_RE.test(first) &&
      !CONTINUATION_STOP.test(first)
    ) {
      lastRow.merchantRaw = `${lastRow.merchantRaw} ${first}`;
      lastRow._preview = previewMerchant(lastRow.merchantRaw);
      lastRowJoins += 1;
      continue;
    }

    lastRow = null;
  }

  if (!rows.length) {
    return {
      ok: false,
      error:
        "Found the statement period but no transactions — if this Triangle statement looks different from usual, the parser needs updating.",
    };
  }

  const CHECK_LABELS = {
    payments: "Payments received",
    purchases: "Purchases",
    interest: "Interest charges",
    cash: "Cash transactions",
    fees: "Fees",
  };
  const checks = Object.keys(stated)
    .filter((key) => stated[key] != null)
    .map((key) => ({
      key,
      label: CHECK_LABELS[key] || key,
      statedCents: stated[key],
      parsedCents: sums[key] || 0,
      ok: stated[key] === (sums[key] || 0),
    }));

  return {
    ok: true,
    bank: "triangle",
    kind: "card",
    product: "Triangle Mastercard",
    last4: firstMatch(norm.map((l) => l.text), MASKED_CARD_RE)?.[1] || null,
    holder: null,
    rows,
    period,
    checks,
    sections: sums,
  };
}

/**
 * Parse a TD credit-card statement. Verified against a real June 2026
 * First Class Travel statement. TD's layout differs from Triangle's:
 *
 * - No section headings — one transactions table flows across pages
 *   (columns at x≈47/95 dates, x≈140 description, amount right-aligned),
 *   ending at "TOTAL NEW BALANCE". Payments are negative rows inline.
 * - Wrapped description fragments print at exactly the description
 *   column's x — a far stronger continuation signal than text shape, so
 *   when geometry is available it replaces the uppercase heuristic
 *   (page headers like "TD FIRST CLASS TRAVEL CARD" are uppercase and
 *   would otherwise qualify).
 * - The right-hand "CALCULATING YOUR BALANCE" box states Purchases &
 *   Other Charges and Payments & Credits — collected in a pre-pass
 *   (those lines can merge onto row lines) and cross-checked against
 *   the parsed sums.
 */
export function parseTdStatement(lines) {
  const norm = lines.map((l) =>
    typeof l === "string"
      ? { text: cleanLine(l), first: cleanLine(l), firstX: null, segments: null }
      : {
          text: cleanLine(l.text),
          first: cleanLine(l.segments?.[0]?.text ?? l.text),
          firstX: l.segments?.[0]?.x ?? null,
          segments: l.segments || null,
        }
  );

  let period = null;
  let statedPurchases = null;
  let statedPayments = null;
  for (const { text } of norm) {
    if (!period) {
      const m = text.match(TD_PERIOD_RE);
      if (m) period = periodFromSpan(m);
    }
    const p = text.match(/purchases\s*&\s*other charges\s+\$?([\d,]{1,10}\.\d{2})/i);
    if (p) statedPurchases = parseAmountToCents(p[1]);
    const c = text.match(/payments\s*&\s*credits\s+-?\$?([\d,]{1,10}\.\d{2})/i);
    if (c) statedPayments = -parseAmountToCents(c[1]); // printed positive, rows are negative
  }
  if (!period) {
    return {
      ok: false,
      error: "Couldn't find the statement period in this PDF — it doesn't look like a TD statement.",
    };
  }

  // x of the segment where a row's description starts.
  const descXFor = (segments, desc) => {
    if (!segments || !desc) return null;
    const head = desc.slice(0, Math.min(8, desc.length));
    return segments.find((s) => cleanLine(s.text).startsWith(head))?.x ?? null;
  };
  const CONTINUATION_STOP_TD = /^(td |transaction|posting|date|activity|amount|total|previous|statement|new balance|continued)/i;

  const rows = [];
  let purchases = 0;
  let payments = 0;
  let lastRow = null;
  let lastRowJoins = 0;
  let lastDescX = null;
  let openRow = null;
  let tableX = null;
  let done = false;

  const record = (row) => {
    rows.push(row);
    if (row.amountCents < 0) payments += row.amountCents;
    else purchases += row.amountCents;
    lastRow = row;
    lastRowJoins = 0;
  };

  for (const { text, first, firstX, segments } of norm) {
    if (done || !text) continue;

    if (/^total new balance\b/i.test(text)) {
      done = true; // everything after is offers / agreement changes
      continue;
    }

    // Right-hand info boxes interleave between rows and their wrapped
    // fragments; skip them without touching continuation state (stated
    // totals were already collected in the pre-pass above).
    if (tableX != null && firstX != null && firstX > tableX + 250) continue;

    const full = text.match(TX_FULL);
    if (full) {
      const row = makeRow(full[1], full[2], full[5], full[6], period);
      if (row) {
        record(row);
        lastDescX = descXFor(segments, full[5]);
        if (firstX != null) tableX = firstX;
      } else {
        lastRow = null;
      }
      openRow = null;
      continue;
    }

    const startOnly = text.match(TX_START);
    if (startOnly) {
      openRow = { monthName: startOnly[1], day: startOnly[2], desc: startOnly[5] };
      lastRow = null;
      lastDescX = descXFor(segments, startOnly[5]);
      if (firstX != null) tableX = firstX;
      continue;
    }

    // A wrapped fragment sits at the description column's x. Without
    // geometry (string fixtures), fall back to the uppercase heuristic.
    const looksLikeFragment =
      first &&
      first.length <= 40 &&
      !CONTINUATION_STOP_TD.test(first) &&
      (firstX != null && lastDescX != null
        ? Math.abs(firstX - lastDescX) <= 12
        : CONTINUATION_RE.test(first));

    if (openRow) {
      const tail = text.match(AMOUNT_TAIL);
      if (tail && (tail[1] === "" || looksLikeFragment)) {
        const row = makeRow(
          openRow.monthName,
          openRow.day,
          `${openRow.desc} ${tail[1]}`.trim(),
          tail[2],
          period
        );
        if (row) record(row);
        openRow = null;
        continue;
      }
      openRow = null;
    }

    if (lastRow && lastRowJoins < 2 && looksLikeFragment) {
      lastRow.merchantRaw = `${lastRow.merchantRaw} ${first}`;
      lastRow._preview = previewMerchant(lastRow.merchantRaw);
      lastRowJoins += 1;
      continue;
    }

    lastRow = null;
  }

  if (!rows.length) {
    return {
      ok: false,
      error:
        "Found the statement period but no transactions — if this TD statement looks different from usual, the parser needs updating.",
    };
  }

  const checks = [];
  if (statedPurchases != null) {
    checks.push({
      key: "purchases",
      label: "Purchases & other charges",
      statedCents: statedPurchases,
      parsedCents: purchases,
      ok: statedPurchases === purchases,
    });
  }
  if (statedPayments != null) {
    checks.push({
      key: "payments",
      label: "Payments & credits",
      statedCents: statedPayments,
      parsedCents: payments,
      ok: statedPayments === payments,
    });
  }

  const texts = norm.map((l) => l.text);
  return {
    ok: true,
    bank: "td",
    kind: "card",
    product: firstMatch(texts, /^td\s+(.{3,40}?)\s+(?:card|visa)\b/i)?.[1] || null,
    last4: firstMatch(texts, MASKED_CARD_RE)?.[1] || null,
    holder: null,
    rows,
    period,
    checks,
    sections: { purchases, payments },
  };
}

// ---- Amex ----
//
// Verified against a real August 2026 Cobalt statement. Amex's layout is the
// tamest of the three:
// - No period line; every page header prints the opening and closing dates
//   side by side ("Jul 16, 2026  Aug 15, 2026") under "Opening Date /
//   Closing Date" — the first line carrying two adjacent full dates is it.
// - Sections: "New Payments" (payments, negative), "New Transactions for
//   <CARDMEMBER>" (one per cardmember, refunds negative inline) and "Other
//   Account Transactions" (fees — the monthly membership fee lives here).
//   Each closes with a "Total of …" line to cross-check; the New
//   Transactions total's cardmember name sometimes wraps BELOW the amount's
//   visual line, so the total regex doesn't require it.
// - Rows never wrap ("Jul 16 Jul 17 SHEIN DISTRIBUTION CANA TORONTO -26.25"),
//   so there is deliberately NO continuation handling: anything that isn't a
//   row, a section marker or a total ("Reference AT…" under payments, page
//   furniture, the interleaved page-3 header) is simply ignored.
// - The Membership Rewards summary re-itemizes charges with NUMERIC dates
//   (07/19/2026), which can't match the month-name row shape — and the
//   "About Your …" / offers pages reset the section anyway.
const AMEX_MARKER_RE = /american express|amex bank of canada/i;
const AMEX_PRODUCT_RE =
  /(?:american express|amex)\W+(?:\w+\W+){0,2}?(cobalt|gold|platinum|green|simplycash|aeroplan|marriott|scene)\b/i;
const AMEX_PERIOD_RE = new RegExp(
  `${MONTH_RE}[a-z]*\\.?\\s+(\\d{1,2}),?\\s+(\\d{4})\\s+${MONTH_RE}[a-z]*\\.?\\s+(\\d{1,2}),?\\s+(\\d{4})`,
  "i"
);
const AMEX_SECTION_STARTS = [
  [/^new payments$/i, "payments"],
  [/^new transactions\b/i, "purchases"],
  [/^other account transactions$/i, "other"],
];
const AMEX_SECTION_EXIT = /^(membership rewards|about your|your offers)/i;
const AMEX_TOTAL_RE = new RegExp(
  `^total of (payment activity|new transactions|other account transactions)\\b.*?${AMOUNT_RE}(?:\\s|$)`,
  "i"
);
const AMEX_TOTAL_SECTION = {
  "payment activity": "payments",
  "new transactions": "purchases",
  "other account transactions": "other",
};

/**
 * Parse an American Express statement from extracted PDF lines. Same
 * contract as the Triangle/TD parsers: {ok, rows, period, checks, sections}
 * with every section's stated total compared against the parsed sum, so a
 * layout redesign fails loudly instead of importing garbage.
 */
export function parseAmexStatement(lines) {
  const texts = lines.map((l) => cleanLine(typeof l === "string" ? l : l.text));

  let period = null;
  for (const t of texts) {
    const m = t.match(AMEX_PERIOD_RE);
    if (m) {
      period = periodFromSpan(m);
      if (period) break;
    }
  }
  if (!period) {
    return {
      ok: false,
      error:
        "Couldn't find the opening/closing dates in this PDF — it doesn't look like an Amex statement.",
    };
  }

  const rows = [];
  const sums = {};
  const stated = {};
  let section = null;

  for (const text of texts) {
    if (!text) continue;

    const total = text.match(AMEX_TOTAL_RE);
    if (total) {
      const key = AMEX_TOTAL_SECTION[total[1].toLowerCase()];
      // Accumulate: a shared account prints one "Total of New Transactions
      // for <NAME>" per cardmember.
      stated[key] = (stated[key] || 0) + parseAmountToCents(total[2]);
      section = null;
      continue;
    }

    const start = AMEX_SECTION_STARTS.find(([re]) => re.test(text));
    if (start) {
      section = start[1];
      continue;
    }

    if (AMEX_SECTION_EXIT.test(text)) {
      section = null;
      continue;
    }

    if (!section) continue;

    const full = text.match(TX_FULL);
    if (full) {
      const row = makeRow(full[1], full[2], full[5], full[6], period);
      if (row) {
        rows.push(row);
        sums[section] = (sums[section] || 0) + row.amountCents;
      }
    }
    // Everything else inside a section is furniture — see layout notes.
  }

  if (!rows.length) {
    return {
      ok: false,
      error:
        "Found the statement dates but no transactions — if this Amex statement looks different from usual, the parser needs updating.",
    };
  }

  const AMEX_CHECK_LABELS = {
    payments: "Payment activity",
    purchases: "New transactions",
    other: "Other account charges",
  };
  const checks = Object.keys(stated)
    .filter((key) => stated[key] != null)
    .map((key) => ({
      key,
      label: AMEX_CHECK_LABELS[key] || key,
      statedCents: stated[key],
      parsedCents: sums[key] || 0,
      ok: stated[key] === (sums[key] || 0),
    }));

  // "ALEX SAMPLE XXXX XXXXX4 84321 Jul 16, 2026 …": the person, then the
  // number with only its last five digits showing.
  const who = firstMatch(texts, /^(.*?)\s*X{4}\s+X{5}\d\s+\d(\d{4})\b/i);
  return {
    ok: true,
    bank: "amex",
    kind: "card",
    product: firstMatch(texts, AMEX_PRODUCT_RE)?.[1] || null,
    last4: who?.[2] || null,
    holder: who?.[1] || null,
    rows,
    period,
    checks,
    sections: sums,
  };
}

// ---- Kawartha Financial Services / Libro (chequing, line of credit) ----
//
// The first *bank account* statement Budgetter parses, and it differs from
// the three card statements in every way that matters:
//
// - **One date per row**, printed without a space ("Aug07"), and no year
//   anywhere on the row — it comes from the "Period Beginning / Period
//   Ending" box.
// - **Two money columns plus a running balance** ("Debits/Interest",
//   "Credits/Principal", "Balance"), so a row line carries TWO
//   amount-shaped tokens: the transaction, then the balance after it.
//   Debits print with a leading minus, credits bare.
// - **Descriptions wrap onto up to three lines**, and the fragments are
//   *not* uppercase ("from Alex") — the card parsers' uppercase
//   continuation heuristic is useless here. Instead a continuation is
//   simply any line inside the table with no leading date and no
//   amount-shaped token, which is unambiguous on this layout.
// - **Two accounts on one statement** (a chequing account and a registered
//   one). Rows are attributed to the account heading above them and we
//   refuse to import when more than one has activity, rather than silently
//   blending two accounts into one Budgetter account.
// - **A running balance to check against.** This is the strong one: every
//   row states the balance after it, so `previous + signed === stated` is a
//   per-row proof that the amount AND its sign were read correctly. The
//   card parsers can only compare section subtotals; here a single misread
//   digit or dropped minus sign is caught on the exact row that caused it,
//   on top of the statement's own "Total Debits"/"Total Credits" lines.
//
// ⚠️ Sign convention: this statement is written from the *bank's* side
// (debits negative, credits positive); Budgetter's is "positive = money
// out". Every amount is therefore negated on the way out — see the note on
// parseKawarthaStatement.
const KAWARTHA_MARKER_RE = /kawartha financial services|libro credit union/i;
const KAWARTHA_BEGIN_RE = /period beginning\s+([a-z]+)\.?\s+(\d{1,2}),?\s*(\d{4})/i;
const KAWARTHA_END_RE = /period ending\s+([a-z]+)\.?\s+(\d{1,2}),?\s*(\d{4})/i;
// "Personal Breakfree ACCOUNT 100000004321 - ALEX" / "Class P NonReg
// ACCOUNT 300000008765". The trailing cardholder name is optional.
const KAWARTHA_ACCOUNT_RE = /^(.*?)\baccount\s+(\d{6,})\b\s*(?:[-–]\s*(.*))?$/i;
// A row starts with a month name and a day, with or without a space.
const KAWARTHA_ROW_RE = new RegExp(`^${MONTH_RE}[a-z]*\\.?\\s*(\\d{1,2})\\b(.*)$`, "i");
const KAWARTHA_TOTAL_RE = new RegExp(`^total\\s+(debits|credits)\\b[^\\d-]*${AMOUNT_RE}`, "i");
const BALANCE_FORWARD_RE = /^balance forward\b/i;
// The heading over each page's table. A description cut off by a page break
// carries on right under it.
const KAWARTHA_TABLE_HEAD_RE = /^interest\s+principal\b/i;
// An ordinary account has a small overdraft; a line of credit is the same
// statement with a big one. That limit is the only thing that tells them apart.
const KAWARTHA_LIMIT_RE = /^authorized overdraft limit\D*?\$?([\d,]+\.\d{2})/i;
const LINE_OF_CREDIT_CENTS = 500000;
// "Eff. NOV 23 Withdrawal …": when the bank backdated a row. Not a name.
const EFFECTIVE_DATE_RE = /^eff\.?\s+[a-z]{3}\.?\s*\d{1,2}\s+/i;
const KAWARTHA_NO_ACTIVITY_RE = /there is no activity for this account/i;
// Page furniture that can otherwise look like description text. "Total
// debits/credits" is matched earlier for its value, but also listed here so
// it always closes an open continuation.
const KAWARTHA_SKIP_RE =
  /^(date\s+description|interest\s+principal|member statement|account number|page[:\s]|if this statement|unauthorized|deposit account interest|interest rate summary|total\s+(debits|credits)\b|kawartha financial services$|kawartha financial services is a division|for inquiries|for lost or stolen|deposit special|enjoy this limited|non-registered|minimum \$|see more rates)/i;

// Amounts always print cents, so requiring ".dd" keeps reference numbers
// ("200000004321", "DX993119") out of the amount slot. Scanned globally
// because a row line holds both the transaction and the balance.
// A balance below zero prints its minus AFTER the number ("4,941.49-").
const KAWARTHA_AMOUNT_SCAN = new RegExp(`-?\\(?\\$?[\\d,]{1,10}\\.\\d{2}\\)?-?`, "g");

/**
 * Bank reference codes are noise that changes every week and would bloat
 * merchant names — and, worse, put a 12-digit account number into storage.
 * Two shapes, two treatments:
 *
 * - a pure digit run of 7+ ("200000004321", "7654321") is an account or
 *   policy number -> masked to "(…4321)", which keeps the counterparty
 *   identifiable while storing only the last four, the same minimization
 *   the app already applies to cards. The parentheses matter:
 *   cleanMerchant() strips a *trailing* digit run, and the closing bracket
 *   is what stops it from eating the mask.
 * - a mixed alphanumeric code of 8+ chars carrying 5+ digits
 *   ("DB567F0200000000020", "DX993119") is a per-transaction trace number,
 *   unique every time and useless as a name -> dropped entirely.
 *
 * Short tokens are always left alone, so "407 ETR" and "CK" survive.
 */
export function maskReferences(desc) {
  return String(desc || "")
    .split(/\s+/)
    .map((token) => {
      if (/^\d{7,}$/.test(token)) return `(…${token.slice(-4)})`;
      const digits = (token.match(/\d/g) || []).length;
      if (token.length >= 8 && digits >= 5 && /^[A-Za-z0-9]+$/.test(token)) return "";
      return token;
    })
    .filter(Boolean)
    .join(" ")
    .trim();
}

const scanAmounts = (s) => {
  KAWARTHA_AMOUNT_SCAN.lastIndex = 0;
  const out = [];
  let m;
  while ((m = KAWARTHA_AMOUNT_SCAN.exec(s)) !== null) {
    out.push({ token: m[0], index: m.index });
    if (m.index === KAWARTHA_AMOUNT_SCAN.lastIndex) KAWARTHA_AMOUNT_SCAN.lastIndex += 1;
  }
  return out;
};

function parseKawarthaPeriod(texts) {
  let begin = null;
  let end = null;
  for (const t of texts) {
    if (!begin) {
      const m = t.match(KAWARTHA_BEGIN_RE);
      if (m) begin = m;
    }
    if (!end) {
      const m = t.match(KAWARTHA_END_RE);
      if (m) end = m;
    }
  }
  if (!begin || !end) return null;
  const sm = MONTH_NUM[begin[1].slice(0, 3).toLowerCase()];
  const em = MONTH_NUM[end[1].slice(0, 3).toLowerCase()];
  if (!sm || !em) return null;
  return {
    startMonth: sm,
    startYear: Number(begin[3]),
    endMonth: em,
    endYear: Number(end[3]),
    startDate: isoDate(begin[3], sm, begin[2]),
    endDate: isoDate(end[3], em, end[2]),
    label: `${begin[1]} ${begin[2]}, ${begin[3]} – ${end[1]} ${end[2]}, ${end[3]}`,
  };
}

/**
 * Parse a Kawartha Financial Services (Libro) account statement.
 *
 * Same contract as the card parsers — {ok, rows, period, checks, sections} —
 * plus `chainMismatches` (rows whose stated balance disagrees with
 * previous + amount) and `kind` ("chequing" or "loc"), which tells the upload
 * flow to run the transfer / card-payment / declared-bill review instead of
 * importing every row as spending.
 *
 * NOTE ON SIGNS: rows come out in *Budgetter's* convention — a debit (money
 * out) becomes a POSITIVE amountCents, a deposit becomes NEGATIVE — so a
 * chequing withdrawal aggregates as spend exactly like a card charge, and
 * deposits drop out of every spend total the same way card credits do.
 * `_statementCents` keeps the original signed value for the review table.
 */
export function parseKawarthaStatement(lines) {
  const texts = lines.map((l) => cleanLine(typeof l === "string" ? l : l.text));

  const period = parseKawarthaPeriod(texts);
  if (!period) {
    return {
      ok: false,
      error:
        "Couldn't find the statement period in this PDF — it doesn't look like a Kawartha / Libro account statement.",
    };
  }

  const stated = {};
  const sections = []; // one per "… ACCOUNT <number>" heading
  let current = null;
  let lastRow = null;
  let joins = 0;
  let parked = null; // the last row of a page, whose description may go on
  let limitCents = 0;

  const openSection = (accountNumber, label, holder) => {
    current = {
      accountNumber,
      label: label || "",
      holder: holder || null,
      rows: [],
      openingCents: null,
      runningCents: null,
      debitsCents: 0,
      creditsCents: 0,
      mismatches: [],
    };
    sections.push(current);
    lastRow = null;
    parked = null;
  };

  for (const text of texts) {
    if (!text) continue;

    const total = text.match(KAWARTHA_TOTAL_RE);
    if (total) {
      stated[total[1].toLowerCase()] = parseAmountToCents(total[2]);
      lastRow = null;
      parked = null;
      continue;
    }
    const limit = text.match(KAWARTHA_LIMIT_RE);
    if (limit) limitCents = Math.max(limitCents, parseAmountToCents(limit[1]) || 0);

    // Checked before the row shape so "Class P NonReg ACCOUNT …" can never
    // be read as a transaction (it can't be — no month-name date — but the
    // guard keeps the two matchers from ever competing).
    const heading = text.match(KAWARTHA_ACCOUNT_RE);
    if (heading && !KAWARTHA_ROW_RE.test(text)) {
      openSection(heading[2], `${heading[1] || ""} ${heading[3] || ""}`.trim(), heading[3]);
      continue;
    }

    if (KAWARTHA_TABLE_HEAD_RE.test(text)) {
      lastRow = parked;
      parked = null;
      continue;
    }
    if (KAWARTHA_NO_ACTIVITY_RE.test(text) || KAWARTHA_SKIP_RE.test(text)) {
      if (lastRow) parked = lastRow;
      lastRow = null;
      continue;
    }

    if (!current) continue;

    const row = text.match(KAWARTHA_ROW_RE);
    const amounts = row ? scanAmounts(row[3]) : [];

    // A row needs a date AND at least one amount; a continuation fragment
    // has neither. That distinction is what makes wrapped lowercase
    // descriptions ("from Alex") safe to join here.
    if (row && amounts.length) {
      parked = null;
      const desc = cleanLine(row[3].slice(0, amounts[0].index)).replace(EFFECTIVE_DATE_RE, "");

      if (amounts.length === 1) {
        // Only a balance on the line: "Aug07 Balance Forward 2,859.72".
        // Seeds the chain; never a transaction.
        if (BALANCE_FORWARD_RE.test(desc)) {
          current.openingCents = parseAmountToCents(amounts[0].token);
          current.runningCents = current.openingCents;
        }
        lastRow = null;
        continue;
      }

      const signedCents = parseAmountToCents(amounts[0].token);
      const balanceCents = parseAmountToCents(amounts[1].token);
      const month = MONTH_NUM[row[1].slice(0, 3).toLowerCase()];
      const day = Number(row[2]);
      if (
        signedCents == null ||
        signedCents === 0 ||
        balanceCents == null ||
        !month ||
        day < 1 ||
        day > 31
      ) {
        lastRow = null;
        continue;
      }

      const merchantRaw = maskReferences(desc);
      if (!merchantRaw) {
        lastRow = null;
        continue;
      }

      // Per-row proof: the balance printed after this row must equal the one
      // before it plus this row's signed amount.
      if (current.runningCents != null) {
        const expected = current.runningCents + signedCents;
        if (expected !== balanceCents) {
          current.mismatches.push({
            postedDate: `${yearFor(month, period)}-${pad2(month)}-${pad2(day)}`,
            merchantRaw,
            expectedCents: expected,
            statedCents: balanceCents,
          });
        }
      }
      // Trust the printed balance going forward, so one bad row can't
      // cascade a mismatch through every row after it.
      current.runningCents = balanceCents;
      if (current.openingCents == null) current.openingCents = balanceCents - signedCents;

      if (signedCents < 0) current.debitsCents += signedCents;
      else current.creditsCents += signedCents;

      const emitted = {
        postedDate: `${yearFor(month, period)}-${pad2(month)}-${pad2(day)}`,
        merchantRaw,
        // Negated: statement-negative debit -> Budgetter-positive spend.
        amountCents: -signedCents,
        _statementCents: signedCents,
        _balanceCents: balanceCents,
        _preview: previewMerchant(merchantRaw),
      };
      current.rows.push(emitted);
      lastRow = emitted;
      joins = 0;
      continue;
    }

    // Wrapped description fragment. Capped at three joins — this layout
    // never wraps further, and the cap stops page furniture from accreting
    // onto a merchant name if the layout ever changes.
    if (lastRow && joins < 3 && !amounts.length && !row) {
      const merged = maskReferences(`${lastRow.merchantRaw} ${text}`);
      if (merged) {
        lastRow.merchantRaw = merged;
        lastRow._preview = previewMerchant(merged);
      }
      joins += 1;
      continue;
    }

    lastRow = null;
  }

  const withRows = sections.filter((s) => s.rows.length);
  if (!withRows.length) {
    return {
      ok: false,
      error:
        "Found the statement period but no transactions — if this Kawartha statement looks different from usual, the parser needs updating.",
    };
  }
  if (withRows.length > 1) {
    return {
      ok: false,
      final: true, // nobody else should have a go at it either
      error:
        `This statement covers ${withRows.length} accounts with activity (` +
        withRows.map((s) => `…${s.accountNumber.slice(-4)}`).join(", ") +
        "). Budgetter imports one account at a time, so this one needs splitting first.",
    };
  }

  const account = withRows[0];
  const checks = [];
  if (stated.debits != null) {
    checks.push({
      key: "debits",
      label: "Total debits",
      statedCents: stated.debits,
      parsedCents: account.debitsCents,
      ok: stated.debits === account.debitsCents,
    });
  }
  if (stated.credits != null) {
    checks.push({
      key: "credits",
      label: "Total credits",
      statedCents: stated.credits,
      parsedCents: account.creditsCents,
      ok: stated.credits === account.creditsCents,
    });
  }
  // Independent of the per-row chain: opening plus everything that moved
  // must land on the closing balance the statement printed.
  if (account.openingCents != null && account.runningCents != null) {
    const computed = account.openingCents + account.debitsCents + account.creditsCents;
    checks.push({
      key: "balance",
      label: "Closing balance",
      statedCents: account.runningCents,
      parsedCents: computed,
      ok: computed === account.runningCents,
    });
  }

  return {
    ok: true,
    kind: limitCents >= LINE_OF_CREDIT_CENTS ? "loc" : "chequing",
    bank: "kawartha",
    product: null,
    last4: account.accountNumber.slice(-4),
    holder: account.holder,
    // "… ACCOUNT 100000004321 - Household Account"
    shared: /\b(household|joint)\b/i.test(account.label),
    rows: account.rows,
    period,
    checks,
    chainMismatches: account.mismatches,
    accountLabel: account.label,
    accountLast4: account.accountNumber.slice(-4),
    openingCents: account.openingCents,
    closingCents: account.runningCents,
    sections: { debits: account.debitsCents, credits: account.creditsCents },
  };
}

// ---------------------------------------------------------------------------
// Tangerine credit card. One table, with the page's info column to its right:
//
//   Transaction  Posted       Description            Category  Amount   Reward
//                             COSTCO WHOLESALE W591
//   15-Nov-2026  16-Nov-2026                         Grocery   $193.84  $0.97
//                             PETERBOROUGH ON
//   06-Nov-2026  06-Nov-2026  PAYMENT - THANK YOU    –        -$145.64  –
//
// A long description is centred on its dates, so its lines print above AND
// below them. As many above as below: that is what tells where one row's text
// ends and the next one's starts. Columns are found by their headings.
const TANGERINE_CARD_RE = /\btangerine\b.*\bcredit card statement\b/i;
const TANGERINE_PERIOD_RE =
  /statement period:?\s*([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?(?:\s*(\d{4}))?\s+to\s+([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s*(\d{4})/i;
const TANGERINE_DATES_RE = /^(\d{1,2})-([a-z]{3})-(\d{4})\s+\d{1,2}-[a-z]{3}-\d{4}\s*(.*)$/i;
const TANGERINE_MONEY_RE = /-?\$[\d,]+\.\d{2}/;

export function parseTangerineCardStatement(lines) {
  const norm = lines.map((l) => {
    const cells = (typeof l === "string" ? [{ x: 0, text: l }] : l.segments || [{ x: 0, text: l.text }]).map(
      ({ x, text }) => ({ x, text: cleanLine(text) })
    );
    return { cells, text: cells.map((c) => c.text).join(" ") };
  });
  const texts = norm.map((l) => l.text);

  const span = firstMatch(texts, TANGERINE_PERIOD_RE);
  const startMonth = MONTH_NUM[span?.[1].toLowerCase()];
  const endMonth = MONTH_NUM[span?.[4].toLowerCase()];
  if (!startMonth || !endMonth) {
    return { ok: false, error: "Couldn't find the statement period in this Tangerine PDF." };
  }
  const endYear = Number(span[6]);
  // "Dec 3 to Jan 2, 2027": the first year isn't printed.
  const startYear = Number(span[3]) || (startMonth > endMonth ? endYear - 1 : endYear);

  // What the summary box says, by its first words.
  const stated = (label) => {
    for (const { cells } of norm) {
      const at = cells.findIndex((c) => label.test(c.text));
      const money = at >= 0 && `${cells[at].text} ${cells[at + 1]?.text || ""}`.match(TANGERINE_MONEY_RE);
      if (money) return parseAmountToCents(money[0]);
    }
    return null;
  };

  const rows = [];
  let columns = null; // { description, category, amount }: their left edges
  let loose = []; // description lines waiting for their row
  let open = null; // the last row, which may still be owed lines below its dates

  // `loose` holds what is owed to the open row, then what sits above the next.
  const settle = (isLast) => {
    const below = open ? (isLast ? loose.length : Math.min(open.above, loose.length)) : 0;
    if (open) open.row.merchantRaw = [...open.parts, ...loose.slice(0, below)].join(" ").trim();
    const rest = loose.slice(below);
    loose = [];
    open = null;
    return rest;
  };

  for (const { cells } of norm) {
    const heading = (re) => cells.find((c) => re.test(c.text));
    if (heading(/^transaction\b/i) && heading(/^description\b/i) && heading(/^amount\b/i)) {
      settle(true); // the table goes on after a page break
      const amount = heading(/^amount\b/i).x;
      columns = {
        description: heading(/^description\b/i).x,
        category: heading(/^category\b/i)?.x ?? amount - 40,
        amount,
      };
      continue;
    }
    if (!columns) continue;
    if (/^new balance\b/i.test(cells[0].text)) {
      settle(true);
      columns = null;
      continue;
    }

    const edge = columns;
    const table = cells.filter((c) => c.x < edge.amount + 80); // the rest is the info column
    if (!table.length) continue;
    const dates = table[0].text.match(TANGERINE_DATES_RE) ||
      (table[1] && `${table[0].text} ${table[1].text}`.match(TANGERINE_DATES_RE));
    const described = table.filter(
      (c) => c.x > edge.description - 10 && c.x < edge.category - 10 && !/^\d{1,2}-[a-z]{3}-\d{4}/i.test(c.text)
    );
    if (dates) {
      const money = table
        .filter((c) => c.x >= edge.category - 10)
        .map((c) => c.text)
        .join(" ")
        .match(TANGERINE_MONEY_RE);
      const month = MONTH_NUM[dates[2].toLowerCase()];
      const above = settle(false);
      if (!money || !month) continue;
      const row = {
        postedDate: isoDate(dates[3], month, dates[1]),
        merchantRaw: "",
        amountCents: parseAmountToCents(money[0]),
      };
      const sameLine = dates[4] || described.map((c) => c.text).join(" ");
      open = { row, above: above.length, parts: [...above, sameLine].filter(Boolean) };
      if (row.amountCents) rows.push(row);
    } else if (described.length && described[0] === table[0]) {
      loose.push(described.map((c) => c.text).join(" "));
    }
  }
  settle(true);

  // Interest and fees are in the summary box; on a statement that has them they
  // are only added here when the balance proves the table left them out.
  const opening = stated(/^previous balance\b/i);
  const closing = stated(/^new balance\b/i);
  const total = () => rows.reduce((sum, r) => sum + r.amountCents, 0);
  const extras = [
    ["INTEREST CHARGES", stated(/^interest charges/i)],
    ["FEES", stated(/^fees\b/i)],
  ].filter(([, cents]) => cents);
  if (opening != null && closing != null && extras.length) {
    const missing = closing - opening - total();
    if (missing === extras.reduce((sum, [, cents]) => sum + cents, 0)) {
      for (const [merchantRaw, amountCents] of extras) {
        rows.push({ postedDate: isoDate(endYear, endMonth, span[5]), merchantRaw, amountCents });
      }
    }
  }

  if (!rows.length) {
    return { ok: false, error: "Found the statement period but no transactions in this Tangerine PDF." };
  }
  for (const row of rows) row._preview = previewMerchant(row.merchantRaw);

  return {
    ok: true,
    bank: "tangerine",
    kind: "card",
    product: firstMatch(texts, /tangerine\s+(\S.*?)\s+credit card statement/i)?.[1] || null,
    last4: firstMatch(texts, /\b\d{4} [\dx*]{4} [x*]{4} (\d{4})\b/i)?.[1] || null,
    holder: firstMatch(texts, /^new balance\s+[-–]\s+(\D+?)\s+-?\$/i)?.[1] || null,
    rows,
    period: {
      startMonth, startYear, endMonth, endYear,
      startDate: isoDate(startYear, startMonth, span[2]),
      endDate: isoDate(endYear, endMonth, span[5]),
      label: `${span[1]} ${span[2]}, ${startYear} – ${span[4]} ${span[5]}, ${endYear}`,
    },
    checks:
      opening != null && closing != null
        ? [{
            key: "balance",
            label: "New balance",
            statedCents: closing,
            parsedCents: opening + total(),
            ok: opening + total() === closing,
          }]
        : [],
    sections: {},
  };
}

/**
 * Detect which bank produced a statement PDF and parse accordingly.
 * Triangle prints "For the period: … to …"; TD prints
 * "STATEMENT PERIOD: … to …"; the others are recognized by their brand
 * text. Kawartha is tested FIRST: it is the one *bank account*
 * statement here, and misrouting it to a card parser would silently invert
 * every sign.
 */
export function parseStatementPdf(lines) {
  const texts = lines.map((l) => cleanLine(typeof l === "string" ? l : l.text));
  if (texts.some((t) => KAWARTHA_MARKER_RE.test(t))) return parseKawarthaStatement(lines);
  if (texts.some((t) => TANGERINE_CARD_RE.test(t))) return parseTangerineCardStatement(lines);
  if (texts.some((t) => PERIOD_RE.test(t))) return parseTriangleStatement(lines);
  if (texts.some((t) => TD_PERIOD_RE.test(t))) return parseTdStatement(lines);
  if (texts.some((t) => AMEX_MARKER_RE.test(t))) return parseAmexStatement(lines);
  // `unknown` sends it to Claude to read instead (Upload/useImportQueue.js).
  return {
    ok: false,
    unknown: true,
    error: "This bank's layout isn't one Budgetter knows yet.",
  };
}
