// Line fixtures mirror a real July 2026 Triangle Mastercard statement,
// including the layout traps: the page-1 account summary (whose lines echo
// section names), the right-hand info column merging onto row lines, wrapped
// descriptions with the amount on either visual line, the Sport Chek
// re-itemization table, and the interest-rate table whose first row starts
// with the word "Purchases".
import {
  parseTriangleStatement,
  parseTdStatement,
  parseAmexStatement,
  parseKawarthaStatement,
  parseTangerineCardStatement,
  parseStatementPdf,
  maskReferences,
} from "./pdf-parsers";
import { KAWARTHA_LINES } from "./__fixtures__/kawarthaStatement";

const seg = (text, x) => ({ x, text });

const STATEMENT_LINES = [
  "Your Triangle™ Mastercard Statement",
  "Statement date: July 4, 2026",
  "For the period: June 5, 2026 to July 4, 2026",
  // -- page 1 account summary: echoes section names, must import nothing --
  "Your account summary",
  "Balance from your last statement $585.47",
  "Payments received Jun 5 to Jul 4, 2026 -585.47",
  "Returns and other credits 0.00",
  "Total credits -$585.47",
  "Purchases 443.10",
  "Cash transactions 0.00",
  "Fees 0.00",
  "Interest charges 15.75",
  "Total charges $458.85",
  "Your New Balance $458.85",
  "Credit limit $1,000.00 Available credit $541.15",
  // -- page 2 transaction tables --
  "Details of your account summary",
  "Payments received - Jun 5 to Jul 4, 2026",
  "TRANSACTION DATE POSTING DATE TRANSACTION DESCRIPTION AMOUNT ($)",
  "Jun 26 Jun 29 BC CTRL CU PMT/PMT BC CTRL CU -585.47",
  "Total payments received -$585.47",
  "Purchases",
  "TRANSACTION DATE POSTING DATE TRANSACTION DESCRIPTION AMOUNT ($)",
  "Purchases - Card #5446 12XX XXXX 5678",
  // info column merged onto the row's visual line (real pdf.js behaviour)
  {
    text: "Jun 06 Jun 08 COSTCO WHOLESALE W591 119.83 Billing errors: If you believe an error has been made",
    segments: [
      seg("Jun 06", 100), seg("Jun 08", 140),
      seg("COSTCO WHOLESALE W591", 200), seg("119.83", 520),
      seg("Billing errors: If you believe an error has been made", 640),
    ],
  },
  // wrapped description sharing its line with more info-column prose
  {
    text: "PETERBOROUGH ON If your card has been stolen or lost: Please call us",
    segments: [
      seg("PETERBOROUGH ON", 200),
      seg("If your card has been stolen or lost: Please call us", 640),
    ],
  },
  "Jun 06 Jun 08 COSTCO GAS W591 PETERBOROUGH ON 77.88",
  "Jun 07 Jun 08 TACO BELL 6334 PETERBOROUGH ON 16.70",
  // wrap with the amount on the SECOND visual line
  "Jun 13 Jun 15 STEAMGAMES.COM 4259522 BELLEVUE",
  "WA 25.00",
  // wrap with the amount on the FIRST visual line
  "Jun 22 Jun 22 ENERCARE HOME SERVICES MARKHAM 29.23",
  "ON",
  "Jun 23 Jun 24 COSTCO WHOLESALE W591 10.72",
  "PETERBOROUGH ON",
  "Jun 23 Jun 25 MTO TSD SO PETERBOROUG 90.00",
  "PETERBOROUGH ON",
  "Jun 27 Jun 29 #298 SPORT CHEK PETERBOROUGH ON 47.45",
  "Jun 27 Jun 29 TACO BELL 6334 PETERBOROUGH ON 26.29",
  "Total purchases for 5446 12XX XXXX 5678 $443.10",
  "Total purchases $443.10",
  "Interest charges",
  "TRANSACTION DATE POSTING DATE TRANSACTION DESCRIPTION AMOUNT ($)",
  "Jul 04 Jul 04 INTEREST CHARGES 15.75",
  "Total interest charges $15.75",
  // -- page 3: neither table below may contribute rows --
  "Other details about your account",
  "Details of your interest charges",
  "Purchases 21.99% 0.06024% 15.75",
  "Cash Transactions and Fees 22.99% 0.06298% 0.00",
  "Total interest charges $15.75",
  "Details of your Sport Chek store purchases",
  "Jun 27 Jun 29 1 SC REUSABLE BAG SM 9 2.00",
  "1 MERCHANDISE 39.99",
  "PST 0.00",
  "GST/HST 5.46",
  "Total for transaction $47.45",
];

describe("parseTriangleStatement", () => {
  const result = parseTriangleStatement(STATEMENT_LINES);

  it("parses the statement", () => {
    expect(result.ok).toBe(true);
  });

  it("finds exactly the 11 real transactions (payment + 9 purchases + interest)", () => {
    expect(result.rows).toHaveLength(11);
  });

  it("infers the year from the statement period", () => {
    expect(result.rows[0].postedDate).toBe("2026-06-26");
    expect(result.rows.at(-1).postedDate).toBe("2026-07-04");
  });

  it("keeps the payment as a negative (credit) amount", () => {
    const payment = result.rows.find((r) => r.merchantRaw.includes("BC CTRL CU"));
    expect(payment.amountCents).toBe(-58547);
  });

  it("ignores the info column merged onto a row's line", () => {
    const costco = result.rows.find((r) => r.amountCents === 11983);
    expect(costco.merchantRaw).toBe("COSTCO WHOLESALE W591 PETERBOROUGH ON");
  });

  it("joins a wrapped description when the amount is on the second line", () => {
    const steam = result.rows.find((r) => r.merchantRaw.startsWith("STEAMGAMES"));
    expect(steam.merchantRaw).toBe("STEAMGAMES.COM 4259522 BELLEVUE WA");
    expect(steam.amountCents).toBe(2500);
    expect(steam.postedDate).toBe("2026-06-13");
  });

  it("joins a wrapped description when the amount is on the first line", () => {
    const enercare = result.rows.find((r) => r.merchantRaw.startsWith("ENERCARE"));
    expect(enercare.merchantRaw).toBe("ENERCARE HOME SERVICES MARKHAM ON");
  });

  it("excludes the Sport Chek itemization and interest-rate tables", () => {
    expect(result.rows.some((r) => r.merchantRaw.includes("REUSABLE BAG"))).toBe(false);
    expect(result.rows.some((r) => /21\.99/.test(r.merchantRaw))).toBe(false);
  });

  it("cross-checks every section total against the statement's own", () => {
    expect(result.checks).toHaveLength(3);
    expect(result.checks.every((c) => c.ok)).toBe(true);
    const purchases = result.checks.find((c) => c.key === "purchases");
    expect(purchases.parsedCents).toBe(44310);
    expect(purchases.statedCents).toBe(44310);
  });

  it("keeps a wrapped fragment when info-column lines interleave (real page-2 geometry)", () => {
    const interleaved = parseTriangleStatement([
      "For the period: June 5, 2026 to July 4, 2026",
      { text: "Purchases", segments: [seg("Purchases", 34)] },
      {
        text: "Jun 06 Jun 08 COSTCO WHOLESALE W591 119.83 • excluding charges for optional products",
        segments: [
          seg("Jun 06 Jun 08 COSTCO WHOLESALE W591", 47),
          seg("119.83", 345),
          seg("• excluding charges for optional products", 383),
        ],
      },
      // info-column lines between the row and its wrapped fragment
      {
        text: "Bank or Affiliates (e.g. credit balance insurance for your account) after the",
        segments: [seg("Bank or Affiliates (e.g. credit balance insurance for your account) after the", 386)],
      },
      { text: "PETERBOROUGH ON", segments: [seg("PETERBOROUGH ON", 128)] },
      { text: "first month.", segments: [seg("first month.", 386)] },
      {
        text: "Jun 06 Jun 08 COSTCO GAS W591 PETERBOROUGH ON 77.88",
        segments: [seg("Jun 06 Jun 08 COSTCO GAS W591 PETERBOROUGH ON", 47), seg("77.88", 346)],
      },
      { text: "Total purchases $197.71", segments: [seg("Total purchases", 39), seg("$197.71", 323)] },
    ]);
    expect(interleaved.ok).toBe(true);
    expect(interleaved.rows[0].merchantRaw).toBe("COSTCO WHOLESALE W591 PETERBOROUGH ON");
    expect(interleaved.rows).toHaveLength(2);
  });

  it("assigns each side of a Dec→Jan statement its own year", () => {
    const wrap = parseTriangleStatement([
      "For the period: December 5, 2026 to January 4, 2027",
      "Purchases",
      "Dec 06 Dec 08 COSTCO WHOLESALE W591 PETERBOROUGH ON 50.00",
      "Jan 02 Jan 03 TIM HORTONS #4821 PETERBOROUGH ON 5.25",
      "Total purchases $55.25",
    ]);
    expect(wrap.ok).toBe(true);
    expect(wrap.rows.map((r) => r.postedDate)).toEqual(["2026-12-06", "2027-01-02"]);
  });

  it("rejects a PDF with no statement period", () => {
    const other = parseTriangleStatement(["Some other bank", "Jan 01 Jan 02 THING 5.00"]);
    expect(other.ok).toBe(false);
    expect(other.error).toMatch(/statement period/i);
  });

  it("rejects a Triangle-looking PDF with no readable rows", () => {
    const empty = parseTriangleStatement([
      "For the period: June 5, 2026 to July 4, 2026",
      "Purchases",
      "Total purchases $0.00",
    ]);
    expect(empty.ok).toBe(false);
  });
});

// Fixtures mirror a real June 2026 TD First Class Travel statement: one
// table flowing across pages with no section headings, page headers between
// row runs, right-hand info boxes (sometimes merged onto row lines), and
// the "CALCULATING YOUR BALANCE" box carrying the stated totals.
describe("parseTdStatement", () => {
  const row = (dates, desc, amount, extra = []) => ({
    text: `${dates[0]} ${dates[1]} ${desc} ${amount}${extra.length ? " " + extra.map((s) => s.text).join(" ") : ""}`,
    segments: [
      seg(dates[0], 47),
      seg(dates[1], 95),
      seg(desc, 140),
      seg(amount, 320),
      ...extra,
    ],
  });
  const frag = (text) => ({ text, segments: [seg(text, 140)] });
  const sidebar = (text) => ({ text, segments: [seg(text, 361)] });

  const TD_LINES = [
    { text: "TD FIRST CLASS TRAVEL CARD", segments: [seg("TD FIRST CLASS TRAVEL CARD", 47)] },
    "STATEMENT DATE: June 29, 2026 1 OF 5",
    "STATEMENT PERIOD: May 28, 2026 to June 29, 2026",
    { text: "TRANSACTION POSTING", segments: [seg("TRANSACTION POSTING", 49)] },
    { text: "DATE DATE ACTIVITY DESCRIPTION AMOUNT($)", segments: [seg("DATE", 49), seg("DATE", 97), seg("ACTIVITY DESCRIPTION", 140), seg("AMOUNT($)", 309)] },
    { text: "PREVIOUS STATEMENT BALANCE $607.64", segments: [seg("PREVIOUS STATEMENT BALANCE", 140), seg("$607.64", 314)] },
    // row with the info column merged onto its visual line
    row(["MAY 26", "MAY 28"], "SUBWAY 14653 PETERBOROUGH", "$11.02", [seg("Credit Limit", 361), seg("$6,000", 553)]),
    // wrapped description, info-box lines interleaved between
    row(["MAY 29", "JUN 1"], "WAL-MART SUPERCENTER#3071", "$64.12"),
    sidebar("The estimated time to pay your New Balance in full"),
    frag("PETERBOROUGH"),
    row(["MAY 29", "JUN 1"], "PAYMENT - THANK YOU", "-$634.99"),
    // mixed-case merchant, single-digit day
    row(["JUN 1", "JUN 2"], "TheChildrensPlace3260 PETERBOROUGH", "$15.73"),
    row(["JUN 9", "JUN 10"], "PULSE PHYSIOTHERAPY ON NORTH", "$90.00"),
    frag("VANCOU"),
    // stated totals in the right-hand box
    sidebar("CALCULATING YOUR BALANCE"),
    { text: "Payments & Credits $2,086.91", segments: [seg("Payments & Credits", 371), seg("$2,086.91", 538)] },
    { text: "Purchases & Other Charges $180.87", segments: [seg("Purchases & Other Charges", 371), seg("$180.87", 542)] },
    { text: "Continued", segments: [seg("Continued", 311)] },
    // next page header — must NOT be swallowed as a description fragment
    { text: "TD FIRST CLASS TRAVEL CARD", segments: [seg("TD FIRST CLASS TRAVEL CARD", 47)] },
    row(["JUN 26", "JUN 29"], "PAYMENT - THANK YOU", "-$1,451.92"),
    { text: "TOTAL NEW BALANCE $449.55", segments: [seg("TOTAL NEW BALANCE", 140), seg("$449.55", 320)] },
    // post-table offer pages: nothing below may become a row
    row(["JUN 30", "JUN 30"], "SHOULD NOT APPEAR", "$99.99"),
  ];

  const result = parseTdStatement(TD_LINES);

  it("parses the statement", () => {
    expect(result.ok).toBe(true);
  });

  it("finds the rows and stops at TOTAL NEW BALANCE", () => {
    expect(result.rows).toHaveLength(6);
    expect(result.rows.some((r) => r.merchantRaw.includes("SHOULD NOT APPEAR"))).toBe(false);
  });

  it("uses the transaction date with the period's year", () => {
    expect(result.rows[0].postedDate).toBe("2026-05-26");
    expect(result.rows[3].postedDate).toBe("2026-06-01");
  });

  it("keeps payments as negative amounts", () => {
    const payments = result.rows.filter((r) => r.amountCents < 0);
    expect(payments.map((r) => r.amountCents)).toEqual([-63499, -145192]);
  });

  it("joins wrapped fragments by description-column x, across info-box lines", () => {
    const walmart = result.rows.find((r) => r.merchantRaw.startsWith("WAL-MART"));
    expect(walmart.merchantRaw).toBe("WAL-MART SUPERCENTER#3071 PETERBOROUGH");
    const pulse = result.rows.find((r) => r.merchantRaw.startsWith("PULSE"));
    expect(pulse.merchantRaw).toBe("PULSE PHYSIOTHERAPY ON NORTH VANCOU");
  });

  it("never appends a page header as a description fragment", () => {
    expect(result.rows.some((r) => r.merchantRaw.includes("TRAVEL CARD"))).toBe(false);
  });

  it("ignores the previous-balance pseudo-row and merged info-column text", () => {
    expect(result.rows.some((r) => /607\.?64/.test(r.merchantRaw))).toBe(false);
    const subway = result.rows.find((r) => r.merchantRaw.startsWith("SUBWAY"));
    expect(subway.merchantRaw).toBe("SUBWAY 14653 PETERBOROUGH");
    expect(subway.amountCents).toBe(1102);
  });

  it("cross-checks both stated totals", () => {
    const purchases = result.checks.find((c) => c.key === "purchases");
    const payments = result.checks.find((c) => c.key === "payments");
    expect(purchases).toEqual(expect.objectContaining({ statedCents: 18087, parsedCents: 18087, ok: true }));
    expect(payments).toEqual(expect.objectContaining({ statedCents: -208691, parsedCents: -208691, ok: true }));
  });
});

// Fixtures mirror a real August 2026 Amex Cobalt statement (cardmember name
// swapped): the page-1 account summary, "Reference AT…" lines under
// payments, refunds negative inline among purchases, the page-3 header
// interleaving mid-section, the "Total of New Transactions for" line whose
// cardmember name wraps BELOW the amount, the membership fee under "Other
// Account Transactions", the interest-rate table whose first row starts with
// "Purchases", and the Membership Rewards re-itemization (numeric dates).
describe("parseAmexStatement", () => {
  const AMEX_LINES = [
    // -- page 1 --
    "American Express Cobalt Card",
    "Statement of Account",
    "Page 1 / 8",
    "Prepared For Account Number Opening Date Closing Date",
    "ALEX SAMPLE XXXX XXXXX4 84321 Jul 16, 2026 Aug 15, 2026",
    "ACCOUNT SUMMARY",
    "Previous Balance $1,065.63",
    "Less Payments $1,065.63",
    "Less Other Credits $0.00",
    "Plus Interest $0.00",
    "Plus Purchases $1,149.67",
    "Plus Fees $15.99",
    "Equals New Balance $1,165.66",
    "Minimum Amount Due on Sep 5, 2026 $10.00",
    "Statement includes payments and charges received by Aug 15, 2026",
    // -- page 2 --
    "Your Transactions",
    "Transaction Date Posting Date Details Amount ($)",
    "New Payments",
    "Jul 16 Jul 16 PAYMENT RECEIVED - THANK YOU -500.00",
    "Reference AT261970007000010015308",
    "Jul 24 Jul 24 PAYMENT RECEIVED - THANK YOU -565.63",
    "Reference AT262050007000010016507",
    "Total of Payment Activity -1,065.63",
    "New Transactions for ALEX SAMPLE",
    "Jul 16 Jul 17 SHEIN DISTRIBUTION CANA TORONTO -26.25",
    "Jul 17 Jul 18 AMZN MKTP CA*I32BC7R13 866-216-1072 79.09",
    "Jul 17 Jul 19 FOODLAND #3396 BOWMANVI ENNISMORE 15.37",
    "Jul 19 Jul 19 AMZN MKTP CA*VW1WW7MJ3 866-216-1072 20.87",
    "Jul 19 Jul 20 IKEA BURLINGTON BURLINGTON 293.62",
    "Jul 19 Jul 20 HOUSE FITNESS PETERBOROUGH 28.25",
    "Jul 20 Jul 21 AMZN MKTP CA*X324O8J83 866-216-1072 28.80",
    "Jul 24 Jul 24 AD FREE FOR PRIMEVIDEO PRIME VIDEO 3.38",
    "Jul 25 Jul 25 AIRWALXHK*STYLEVANA AIR HK 187.73",
    "Jul 26 Jul 27 WIKIPEDIA GIFT SAN FRANCISCO 2.75",
    "Jul 27 Jul 28 PARKHILL ANIMAL HOSPIT SELWYN 214.70",
    "Jul 31 Aug 1 AMAZON.CA PRIME MEMBER AMAZON.CA/PRI 5.64",
    "Aug 2 Aug 3 HOUSE FITNESS PETERBOROUGH 28.25",
    // -- page-3 header interleaves MID-SECTION and must not disturb it --
    "American Express Cobalt Card",
    "Statement of Account",
    "Page 3 / 8",
    "Prepared For Account Number Opening Date Closing Date",
    "ALEX SAMPLE XXXX XXXXX4 84321 Jul 16, 2026 Aug 15, 2026",
    "Your Transactions",
    "Transaction Date Posting Date Details Amount ($)",
    "Aug 3 Aug 4 AMZN MKTP CA*567JX5CB1 866-216-1072 25.98",
    "Aug 3 Aug 4 AMZN MKTP CA*561SL6LK0 866-216-1072 22.59",
    "Aug 3 Aug 4 AMZN MKTP CA*561O70ZI0 866-216-1072 19.20",
    "Aug 3 Aug 4 AMZN MKTP CA*563GK1FC2 866-216-1072 18.07",
    "Aug 4 Aug 6 FRESHCO #2927 PETERBORO PETERBOROUGH 47.25",
    "Aug 6 Aug 7 APPLE.COM/BILL TORONTO 3.35",
    "Aug 8 Aug 8 STATEMENT HOUSE Peterborough 33.90",
    "Aug 9 Aug 9 AMZN MKTP CA 866-216-1072 -22.59",
    "Aug 9 Aug 9 AMZN MKTP CA 866-216-1072 -25.98",
    "Aug 9 Aug 10 LOVISA 60308 PETERBOROUGH 86.98",
    "Aug 11 Aug 12 FLOWERTOWN CANNABIS INC BRIDGENORTH 21.46",
    "Aug 13 Aug 14 AMAZON.CA*5H4QL9S71 866-216-1072 9.03",
    "Aug 14 Aug 14 WAL-MART 3071 3071 PETERBOROUGH 20.35",
    "Aug 14 Aug 14 AMAZON.CA*5H0L68981 866-216-1072 7.88",
    // cardmember name wraps BELOW the total's visual line
    "Total of New Transactions for 1,149.67",
    "ALEX SAMPLE",
    "Other Account Transactions",
    "Aug 15 Aug 15 MEMBERSHIP FEE INSTALLMENT 15.99",
    "Total of Other Account Transactions 15.99",
    // -- pages 4-8: nothing below may contribute rows --
    "About Your Credit Limit",
    "About Your Interest Rates",
    "Purchases 0.0603% 0.00 21.99% 21.99% 25.99% 29.99%",
    "About Your Statement",
    "Membership Rewards",
    "Account Summary from 07/16/2026 to 08/15/2026",
    "07/19/2026 FOODLAND #3396 BOWMANVI ENNISMORE $15.37 77",
    "08/06/2026 FRESHCO #2927 PETERBORO PETERBOROUGH $47.25 236",
    "5 pts/$1 Eligible Food/Drink $62.62 313",
    "Your Offers and Account Information",
  ];

  const result = parseAmexStatement(AMEX_LINES);

  it("parses the statement", () => {
    expect(result.ok).toBe(true);
  });

  it("finds exactly the 30 real rows (2 payments + 27 transactions + 1 fee)", () => {
    expect(result.rows).toHaveLength(30);
  });

  it("takes the period from the Opening/Closing Date header", () => {
    expect(result.period.label).toBe("Jul 16, 2026 – Aug 15, 2026");
  });

  it("uses the transaction date with the period's year", () => {
    expect(result.rows[0].postedDate).toBe("2026-07-16");
    expect(result.rows.at(-1).postedDate).toBe("2026-08-15");
    const prime = result.rows.find((r) => r.merchantRaw.includes("PRIME MEMBER"));
    expect(prime.postedDate).toBe("2026-07-31");
  });

  it("keeps payments negative and untouched by their Reference lines", () => {
    const payments = result.rows.filter((r) => r.merchantRaw === "PAYMENT RECEIVED - THANK YOU");
    expect(payments.map((r) => r.amountCents)).toEqual([-50000, -56563]);
    expect(result.rows.some((r) => /reference|AT2619/i.test(r.merchantRaw))).toBe(false);
  });

  it("keeps refunds negative inline among purchases", () => {
    const shein = result.rows.find((r) => r.merchantRaw.startsWith("SHEIN"));
    expect(shein.amountCents).toBe(-2625);
  });

  it("imports the membership fee from Other Account Transactions", () => {
    const fee = result.rows.find((r) => r.merchantRaw === "MEMBERSHIP FEE INSTALLMENT");
    expect(fee.amountCents).toBe(1599);
  });

  it("cross-checks all three stated totals, including the wrapped-name one", () => {
    expect(result.checks).toHaveLength(3);
    expect(result.checks.every((c) => c.ok)).toBe(true);
    const purchases = result.checks.find((c) => c.key === "purchases");
    expect(purchases.statedCents).toBe(114967);
    expect(purchases.parsedCents).toBe(114967);
    const payments = result.checks.find((c) => c.key === "payments");
    expect(payments.statedCents).toBe(-106563);
  });

  it("imports nothing from the rewards re-itemization or rate tables", () => {
    expect(result.rows.filter((r) => r.merchantRaw.includes("FOODLAND"))).toHaveLength(1);
    expect(result.rows.some((r) => /21\.99|Eligible/i.test(r.merchantRaw))).toBe(false);
  });

  it("assigns each side of a Dec→Jan statement its own year", () => {
    const wrap = parseAmexStatement([
      "American Express Cobalt Card",
      "ALEX SAMPLE XXXX XXXXX4 84321 Dec 16, 2026 Jan 15, 2027",
      "New Transactions for ALEX SAMPLE",
      "Dec 20 Dec 21 FRESHCO #2927 PETERBORO PETERBOROUGH 50.00",
      "Jan 3 Jan 4 TIM HORTONS #4821 PETERBOROUGH 5.25",
      "Total of New Transactions for 55.25",
    ]);
    expect(wrap.ok).toBe(true);
    expect(wrap.rows.map((r) => r.postedDate)).toEqual(["2026-12-20", "2027-01-03"]);
  });

  it("rejects a PDF with no opening/closing dates", () => {
    const other = parseAmexStatement(["Some other bank", "Jan 01 Jan 02 THING 5.00"]);
    expect(other.ok).toBe(false);
    expect(other.error).toMatch(/opening\/closing/i);
  });

  it("rejects an Amex-looking PDF with no readable rows", () => {
    const empty = parseAmexStatement([
      "ALEX SAMPLE XXXX XXXXX4 84321 Jul 16, 2026 Aug 15, 2026",
      "New Payments",
      "Total of Payment Activity 0.00",
    ]);
    expect(empty.ok).toBe(false);
  });
});

describe("parseStatementPdf (bank detection)", () => {
  it("routes Triangle statements by their period line", () => {
    const r = parseStatementPdf([
      "For the period: June 5, 2026 to July 4, 2026",
      "Purchases",
      "Jun 06 Jun 08 COSTCO WHOLESALE W591 119.83",
      "Total purchases $119.83",
    ]);
    expect(r.ok).toBe(true);
    expect(r.rows[0].merchantRaw).toBe("COSTCO WHOLESALE W591");
  });

  it("routes TD statements by their period line", () => {
    const r = parseStatementPdf([
      "STATEMENT PERIOD: May 28, 2026 to June 29, 2026",
      "MAY 26 MAY 28 SUBWAY 14653 PETERBOROUGH $11.02",
      "TOTAL NEW BALANCE $11.02",
    ]);
    expect(r.ok).toBe(true);
    expect(r.rows[0].merchantRaw).toBe("SUBWAY 14653 PETERBOROUGH");
  });

  it("routes Amex statements by their brand text", () => {
    const r = parseStatementPdf([
      "Amex Bank of Canada",
      "ALEX SAMPLE XXXX XXXXX4 84321 Jul 16, 2026 Aug 15, 2026",
      "New Transactions for ALEX SAMPLE",
      "Jul 19 Jul 20 IKEA BURLINGTON BURLINGTON 293.62",
      "Total of New Transactions for 293.62",
    ]);
    expect(r.ok).toBe(true);
    expect(r.rows[0].merchantRaw).toBe("IKEA BURLINGTON BURLINGTON");
  });

  it("rejects PDFs from unknown banks", () => {
    const r = parseStatementPdf(["Some Other Bank", "Jan 01 Jan 02 THING 5.00"]);
    expect(r.ok).toBe(false);
    expect(r.unknown).toBe(true); // which is what sends it to Claude
  });
});

describe("parseKawarthaStatement", () => {
  const result = parseKawarthaStatement(KAWARTHA_LINES);

  test("recognizes the statement and its period", () => {
    expect(result.ok).toBe(true);
    expect(result.kind).toBe("chequing");
    expect(result.bank).toBe("kawartha");
    expect(result.period).toMatchObject({
      startMonth: 8,
      startYear: 2026,
      endMonth: 9,
      endYear: 2026,
    });
    expect(result.accountLast4).toBe("4321");
  });

  test("finds every transaction and no page furniture", () => {
    // 17 debits + 9 credits across three pages; "Balance Forward" is not a
    // transaction, and the ad panel, rate tables and footers contribute none.
    expect(result.rows).toHaveLength(26);
    expect(result.rows.filter((r) => r.amountCents > 0)).toHaveLength(17);
    expect(result.rows.filter((r) => r.amountCents < 0)).toHaveLength(9);
  });

  test("every stated total and the closing balance reconcile", () => {
    // -4,894.85 debits / 4,123.60 credits, in the statement's own signs.
    expect(result.checks.find((c) => c.key === "debits")).toMatchObject({
      statedCents: -489485,
      parsedCents: -489485,
      ok: true,
    });
    expect(result.checks.find((c) => c.key === "credits")).toMatchObject({
      statedCents: 412360,
      parsedCents: 412360,
      ok: true,
    });
    expect(result.checks.find((c) => c.key === "balance")).toMatchObject({
      statedCents: 208847,
      parsedCents: 208847,
      ok: true,
    });
    expect(result.checks.every((c) => c.ok)).toBe(true);
  });

  test("the running balance proves every row, one by one", () => {
    expect(result.chainMismatches).toEqual([]);
    expect(result.openingCents).toBe(285972);
    expect(result.closingCents).toBe(208847);
  });

  test("inverts the bank's signs into Budgetter's money-out convention", () => {
    // Statement prints a withdrawal as -500.00; Budgetter counts money out
    // as positive so it aggregates like a card charge.
    const weekly = result.rows.find((r) => r.merchantRaw.includes("Weekly deposit"));
    expect(weekly).toMatchObject({
      postedDate: "2026-08-07",
      merchantRaw: "Withdrawal Weekly deposit from Alex",
      amountCents: 50000,
      _statementCents: -50000,
    });
    // A deposit becomes negative, so it drops out of every spend total the
    // same way a card credit does.
    const payroll = result.rows.find((r) => r.merchantRaw.includes("SAMPLE EMPLOYER"));
    expect(payroll).toMatchObject({ postedDate: "2026-08-12", amountCents: -99965 });
  });

  test("joins wrapped descriptions, including lowercase fragments", () => {
    const merchants = result.rows.map((r) => r.merchantRaw);
    expect(merchants).toContain("Withdrawal Weekly deposit from Alex");
    expect(merchants).toContain("Online Bill Payment Canadian Tire Mastercard");
    expect(merchants).toContain("Online Bill Payment Home Depot - Citi Cards");
    expect(merchants).toContain("Online Bill Payment 407 ETR");
    expect(merchants).toContain("Point Of Sale Withdrawal ALMOST PERFECT");
  });

  test("masks account numbers and drops per-transaction trace codes", () => {
    const merchants = result.rows.map((r) => r.merchantRaw);
    // 12-digit internal account number -> last four only.
    expect(merchants).toContain("Deposit Transfer from (…4321)");
    expect(merchants).toContain("Withdrawal MD Tfr to (…4321) CK");
    // Weekly-changing trace code dropped entirely, so the five AVISO rows
    // share one merchant name instead of five.
    expect(merchants.filter((m) => m === "External Withdrawal Miscellaneous Payments AVISO FNCL"))
      .toHaveLength(5);
    // No long digit run survives anywhere in what would be stored.
    expect(merchants.some((m) => /\d{7,}/.test(m))).toBe(false);
  });

  test("ignores the second account when it has no activity", () => {
    // Its "Balance Forward 0.00" must not become a transaction, and its
    // rate tables must not be joined onto the last real row.
    expect(result.rows.some((r) => r.merchantRaw.includes("Balance Forward"))).toBe(false);
    expect(result.rows[result.rows.length - 1]).toMatchObject({
      postedDate: "2026-09-04",
      merchantRaw: "Deposit Transfer from (…4321)",
    });
  });

  test("refuses to blend two accounts that both have activity", () => {
    const twoActive = KAWARTHA_LINES.map((l) =>
      l === "There is no activity for this account."
        ? "Aug15 Point Of Sale Withdrawal -10.00 -10.00"
        : l
    );
    const bad = parseKawarthaStatement(twoActive);
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/2 accounts with activity/);
    expect(bad.error).toContain("…4321");
    expect(bad.error).toContain("…8765");
  });

  test("a misread amount breaks the balance chain loudly", () => {
    const typo = KAWARTHA_LINES.map((l) =>
      l === "Aug26 Point Of Sale Withdrawal -14.81 3,175.26"
        ? "Aug26 Point Of Sale Withdrawal -74.81 3,175.26"
        : l
    );
    const bad = parseKawarthaStatement(typo);
    expect(bad.ok).toBe(true); // rows still parse…
    expect(bad.chainMismatches).toHaveLength(1); // …but the row is flagged
    expect(bad.chainMismatches[0]).toMatchObject({
      postedDate: "2026-08-26",
      expectedCents: 311526,
      statedCents: 317526,
    });
    // and the stated totals disagree too, independently
    expect(bad.checks.find((c) => c.key === "debits").ok).toBe(false);
  });

  test("a dropped minus sign is caught even though the digits are right", () => {
    const flipped = KAWARTHA_LINES.map((l) =>
      l === "Aug13 Online Bill Payment -1,105.70 2,190.77"
        ? "Aug13 Online Bill Payment 1,105.70 2,190.77"
        : l
    );
    const bad = parseKawarthaStatement(flipped);
    expect(bad.chainMismatches).toHaveLength(1);
    expect(bad.checks.find((c) => c.key === "balance").ok).toBe(false);
  });

  test("rejects a PDF that isn't a Kawartha statement", () => {
    expect(parseKawarthaStatement(["Some other bank", "Total Debits -1.00"])).toMatchObject({
      ok: false,
    });
  });
});

describe("which account a statement belongs to", () => {
  test("a chequing account names its number, holder and dates", () => {
    const r = parseKawarthaStatement(KAWARTHA_LINES);
    expect(r).toMatchObject({ bank: "kawartha", kind: "chequing", last4: "4321", holder: "ALEX", shared: false });
    expect(r.period).toMatchObject({ startDate: "2026-08-07", endDate: "2026-09-06" });
  });

  test("a household account is joint", () => {
    const lines = KAWARTHA_LINES.map((l) => l.replace("- ALEX", "- Household Account"));
    expect(parseKawarthaStatement(lines).shared).toBe(true);
  });

  test("Amex names its product, cardholder and the end of its number", () => {
    const r = parseStatementPdf([
      "American Express Cobalt Card",
      "ALEX SAMPLE XXXX XXXXX4 84321 Jul 16, 2026 Aug 15, 2026",
      "New Transactions for ALEX SAMPLE",
      "Jul 20 Jul 21 SOME SHOP 5.00",
    ]);
    expect(r).toMatchObject({ bank: "amex", kind: "card", product: "Cobalt", last4: "4321", holder: "ALEX SAMPLE" });
  });

  test("Triangle's masked number gives its last four", () => {
    const r = parseStatementPdf([
      "Account number: 5446 12XX XXXX 5678",
      "For the period: June 5, 2026 to July 4, 2026",
      "Purchases",
      "Jun 06 Jun 08 SOME SHOP 5.00",
    ]);
    expect(r).toMatchObject({ bank: "triangle", last4: "5678" });
  });
});

describe("a Kawartha line of credit", () => {
  const LOC = [
    "kawartha FINANCIAL SERVICES",
    "Period Beginning Nov 07, 2026",
    "Period Ending Dec 06, 2026",
    "Personal CHQ ACCOUNT 400000005555",
    "Date Description Debits/ Credits/ Balance",
    "Interest Principal",
    "Nov07 Balance Forward 1,000.00-",
    "Nov12 Withdrawal Transfer to -250.00 1,250.00-",
    "200000004321",
    "Nov30 External Withdrawal Bill -90.92 1,340.92-",
    "If this statement does not agree with your records, please contact our office.",
    "Account Number: 400000005555",
    "Page: 2 of 2",
    "kawartha FINANCIAL SERVICES",
    "Date Description Debits/ Credits/ Balance",
    "Interest Principal",
    "Payment Some Utility",
    "Dec01 Eff. NOV 23 Deposit Payroll 400.00 940.92-",
    "Total Debits -340.92",
    "Total Credits 400.00",
    "Authorized Overdraft Limit ........................ $23,000.00",
    "Unauthorized Overdraft Interest Paid YTD ................ $0.00",
  ];
  const r = parseStatementPdf(LOC);

  test("is told apart from chequing by its limit", () => {
    expect(r).toMatchObject({ ok: true, kind: "loc", last4: "5555" });
  });

  test("balances below zero still prove every row", () => {
    expect(r.openingCents).toBe(-100000);
    expect(r.closingCents).toBe(-94092);
    expect(r.chainMismatches).toEqual([]);
    expect(r.checks.every((c) => c.ok)).toBe(true);
  });

  test("a description carries on over a page break", () => {
    expect(r.rows[1].merchantRaw).toBe("External Withdrawal Bill Payment Some Utility");
  });

  test("a backdated row loses its date note, not its name", () => {
    expect(r.rows[2].merchantRaw).toBe("Deposit Payroll");
  });
});

describe("a Triangle section that is harder to spot", () => {
  const row = (text) => ({ text, segments: [seg(text, 47)] });
  const lines = (...body) => ["For the period: June 5, 2026 to July 4, 2026", ...body];

  test("purchases go on after a page break", () => {
    const { rows, checks } = parseTriangleStatement(
      lines(
        "Purchases - Card #5446 12XX XXXX 0000",
        "Jun 06 Jun 08 FIRST SHOP 10.00",
        "Information about your account",
        "Purchases (continued)",
        "Jun 09 Jun 10 SECOND SHOP 5.50",
        "Total purchases $15.50"
      )
    );
    expect(rows.map((r) => r.merchantRaw)).toEqual(["FIRST SHOP", "SECOND SHOP"]);
    expect(checks[0].ok).toBe(true);
  });

  test("a heading that shares its line with the info column still counts", () => {
    const { rows, checks } = parseTriangleStatement(
      lines(
        {
          text: "Interest charges of Somebody International Incorporated.",
          segments: [seg("Interest charges", 47), seg("of Somebody International Incorporated.", 383)],
        },
        row("Jul 04 Jul 04 INTEREST CHARGES 12.97"),
        "Total interest charges $12.97"
      )
    );
    expect(rows).toHaveLength(1);
    expect(checks[0].ok).toBe(true);
  });

  test("a summary or rate line with the same name does not", () => {
    const { rows } = parseTriangleStatement(
      lines(
        "Purchases",
        row("Jun 06 Jun 08 SHOP 10.00"),
        "Details of your interest charges",
        { text: "Purchases 19.99%", segments: [seg("Purchases", 47), seg("19.99%", 200)] },
        row("Jun 06 Jun 08 ITEMIZED AGAIN 10.00")
      )
    );
    expect(rows).toHaveLength(1);
  });
});

describe("parseTangerineCardStatement", () => {
  const line = (...cells) => ({
    text: cells.map(([, t]) => t).join(" "),
    segments: cells.map(([x, t]) => seg(t, x)),
  });
  const HEAD = [
    line([42, "Transaction"], [91, "Posted"], [140, "Description"], [259, "Category"], [300, "Amount Reward"]),
    line([42, "Date"], [91, "Date"], [335, "Earned"]),
  ];
  const INFO = [397, "Interest rates"]; // the column to the right of the table
  const statement = ({ period = "Nov 3 to Dec 2, 2026", interest = "$0.00", balance = "$107.50", body } = {}) => [
    line([36, "Tangerine Money-Back Credit Card statement."]),
    line([387, "Account number"], [500, "5360 xxxx xxxx 0042"]),
    line([387, "Statement period"], [500, period]),
    line([387, "Previous balance"], [546, "$50.00"]),
    line([387, "Interest charges*"], [555, interest]),
    line([36, "Furniture, Grocery and more. You earn 0.50%"], [387, "Fees"], [555, "$0.00"]),
    line([36, "Rewards on all other purchases."], [387, "New balance"], [550, balance]),
    ...HEAD,
    ...(body || [
      line([42, "26-Nov-2026 26-Nov-2026 PAYMENT - THANK YOU"], [269, "–"], [293, "-$50.00"], [342, "–"], INFO),
      line([140, "BIG STORE W000"], [397, "Transaction Type"]),
      line([42, "15-Nov-2026 16-Nov-2026"], [262, "Grocery"], [296, "$90.00 $1.80"]),
      line([140, "SOMEWHERE ON"]),
      line([397, "Purchases"], [502, "20.95%"], [566, "$0.00"]),
      line([140, "A VERY LONG"]),
      line([42, "12-Nov-2026 13-Nov-2026 NAME FOR"], [300, "$12.50"], [336, "$0.06"]),
      line([140, "A SHOP"]),
      line([42, "06-Nov-2026 06-Nov-2026 CAFE"], [300, "$5.00"]),
    ]),
    line([41, "New Balance – ROBIN Q SAMPLE"], [305, `${balance} $1.86`]),
    line([140, "NOT A ROW"]),
  ];

  test("knows the bank, the card and the dates", () => {
    expect(parseStatementPdf(statement())).toMatchObject({
      ok: true,
      bank: "tangerine",
      kind: "card",
      product: "Money-Back",
      last4: "0042",
      holder: "ROBIN Q SAMPLE",
      period: { startDate: "2026-11-03", endDate: "2026-12-02" },
    });
  });

  test("a name printed above and below its dates goes to the right row", () => {
    const { rows, checks } = parseTangerineCardStatement(statement());
    expect(rows.map((r) => [r.postedDate, r.merchantRaw, r.amountCents])).toEqual([
      ["2026-11-26", "PAYMENT - THANK YOU", -5000],
      ["2026-11-15", "BIG STORE W000 SOMEWHERE ON", 9000],
      ["2026-11-12", "A VERY LONG NAME FOR A SHOP", 1250],
      ["2026-11-06", "CAFE", 500],
    ]);
    expect(checks).toEqual([expect.objectContaining({ key: "balance", ok: true })]);
  });

  test("the table goes on over a page break", () => {
    const body = [
      line([140, "BIG STORE"]),
      line([42, "15-Nov-2026 16-Nov-2026"], [296, "$50.00"]),
      line([140, "SOMEWHERE ON"]),
      line([540, "Page 2 of 4"]),
      ...HEAD,
      line([140, "OTHER STORE"]),
      line([42, "12-Nov-2026 13-Nov-2026"], [296, "$7.50"]),
      line([140, "ELSEWHERE ON"]),
    ];
    const { rows, checks } = parseTangerineCardStatement(statement({ body }));
    expect(rows.map((r) => r.merchantRaw)).toEqual(["BIG STORE SOMEWHERE ON", "OTHER STORE ELSEWHERE ON"]);
    expect(checks[0].ok).toBe(true);
  });

  test("a missed row shows up in the balance", () => {
    expect(parseTangerineCardStatement(statement({ balance: "$120.00" })).checks[0].ok).toBe(false);
  });

  test("interest that is only in the summary is added when the balance proves it", () => {
    const { rows, checks } = parseTangerineCardStatement(statement({ interest: "$2.50", balance: "$110.00" }));
    expect(rows[rows.length - 1]).toMatchObject({ merchantRaw: "INTEREST CHARGES", amountCents: 250, postedDate: "2026-12-02" });
    expect(checks[0].ok).toBe(true);
    expect(parseTangerineCardStatement(statement({ interest: "$2.50" })).rows).toHaveLength(4); // already in the table
  });

  test("a statement over New Year starts in the old year", () => {
    const start = (period) => parseStatementPdf(statement({ period })).period.startDate;
    expect(start("Dec 3 to Jan 2, 2027")).toBe("2026-12-03");
    expect(start("Dec 3, 2026 to Jan 2, 2027")).toBe("2026-12-03"); // written like TD's, still Tangerine
  });
});

describe("maskReferences", () => {
  test("keeps short numbers that are part of a merchant name", () => {
    expect(maskReferences("Online Bill Payment 407 ETR")).toBe("Online Bill Payment 407 ETR");
    expect(maskReferences("NSLSC 7654321")).toBe("NSLSC (…4321)");
    expect(maskReferences("AVISO FNCL DB567F0200000000020")).toBe("AVISO FNCL");
    expect(maskReferences("SERVICE LTD CPT DX993119")).toBe("SERVICE LTD CPT");
    expect(maskReferences("200000004321 CK")).toBe("(…4321) CK");
  });
});
