import { createRequire } from "node:module";
import assert from "node:assert/strict";
const require = createRequire(import.meta.url);
const { periodKey, pickPeriod, periodYears, periodMonths, latestInYear, yearWindow, monthsBetween, topN, addMonths } = require("../.tmp/test/periods.js");
const { buildTimeline, parseHistory, FIELD_SEP, ROW_SEP } = require("../.tmp/test/history.js");

assert.equal(periodKey(202611), 202611);
assert.equal(periodKey("202611"), 202611);
assert.equal(periodKey("2026-11"), 202611);
assert.equal(periodKey("2026-11-01T00:00:00"), 202611);
assert.equal(periodKey(new Date(2026, 10, 15)), 202611);
assert.equal(periodKey(202613), null);
assert.equal(periodKey("November 2026"), null);
assert.equal(periodKey(null), null);

const av = [202511, 202512, 202601, 202610, 202611];
assert.equal(pickPeriod(av, null), 202611);
assert.equal(pickPeriod(av, 202601), 202601);
assert.equal(pickPeriod(av, 202405), 202611);
assert.equal(pickPeriod([], 202611), null);
assert.deepEqual(periodYears(av), [2026, 2025]);
assert.deepEqual(periodMonths(av, 2025), [11, 12]);
assert.equal(latestInYear(av, 2025), 202512);
assert.equal(latestInYear(av, 2025, 11), 202511);
assert.equal(latestInYear(av, 2024), null);
assert.deepEqual(yearWindow(202611), { from: 202510, to: 202611, current: 202611 });
assert.deepEqual(yearWindow(202701), { from: 202512, to: 202701, current: 202701 });
assert.deepEqual(yearWindow(202612), { from: 202511, to: 202612, current: 202612 });
assert.deepEqual(yearWindow(202602), { from: 202501, to: 202602, current: 202602 });
assert.equal(monthsBetween(yearWindow(202701).from, 202701).length, 14, "rolling 14 months");
assert.equal(addMonths(202601, -1), 202512);
assert.equal(addMonths(202512, 1), 202601);
assert.equal(addMonths(202701, -14), 202511);
assert.deepEqual(monthsBetween(202511, 202602), [202511, 202512, 202601, 202602]);

// Top N: highest first, by size with negatives, blanks last, original order kept
const rows = [["a", 5], ["b", -20], ["c", null], ["d", 10], ["e", 1]];
assert.deepEqual(topN(rows, 2, r => r[1]).map(r => r[0]), ["a", "d"]);
assert.deepEqual(topN(rows, 2, r => r[1], true).map(r => r[0]), ["b", "d"]);
assert.deepEqual(topN(rows, 0, r => r[1]).length, 5);
assert.deepEqual(topN(rows, 4, r => r[1]).map(r => r[0]), ["a", "b", "d", "e"]);

// Timeline with the year window: months without a comment take the report's values
{
    const F = FIELD_SEP;
    const hist = parseHistory([
        ["202507", "2025-08-02T09:00:00", "a", "100", "", "2025-07-31", "", "old"].join(F),
        ["202603", "2026-04-02T09:00:00", "a", "300", "", "2026-03-31", "", "march"].join(F),
        ["202612", "2027-01-02T09:00:00", "a", "999", "", "2026-12-31", "", "after"].join(F)
    ].join(ROW_SEP), 36);
    const values = new Map([[202601, { amount: 250, details: [{ label: "B1", value: 250 }], date: new Date(2026, 0, 31) }],
                            [202603, { amount: 310, details: [], date: new Date(2026, 2, 31) }]]);
    const t = buildTimeline(hist, new Map(), 36, true, { from: 202512, to: 202604, values });
    assert.deepEqual(t.map(e => e.month), [202507, 202512, 202601, 202602, 202603, 202604]);
    const jan = t.find(e => e.month === 202601);
    assert.equal(jan.noComment, true);
    assert.equal(jan.amount, 250);
    assert.equal(jan.details.length, 1);
    assert.equal(jan.snapshotDate.getDate(), 31);
    const feb = t.find(e => e.month === 202602);
    assert.equal(feb.noComment, true);
    assert.equal(feb.amount, null, "no data: no amount");
    assert.equal(feb.snapshotDate.getMonth(), 1, "end of February");
    const mar = t.find(e => e.month === 202603);
    assert.equal(mar.noComment, undefined, "a comment month is not marked as without comment");
    assert.equal(mar.comment, "march", "the comment is kept");
    assert.equal(mar.amount, 310, "a comment month shows the report's value, not the snapshot (300)");
    assert.equal(mar.delta, 310 - 250, "delta across report values");
    // A comment month the report has no values for keeps its snapshot
    assert.equal(t.find(e => e.month === 202507).amount, 100);
    assert.equal(t[t.length - 1].latest, true);
    assert.equal(t.some(e => e.month === 202612), false, "nothing after the chosen month");
    // max smaller than the window: the window is still kept whole
    assert.equal(buildTimeline(hist, new Map(), 3, true, { from: 202512, to: 202604, values }).length, 5);
    // The whole year: December comes after November, Latest stays on the month shown
    const y = buildTimeline(hist, new Map(), 36, true, { from: 202512, to: 202612, current: 202611, values });
    assert.deepEqual(y.filter(e => e.month >= 202512).map(e => e.month % 100), [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    assert.equal(y.find(e => e.latest).month, 202611);
    const dec = y[y.length - 1];
    assert.equal(dec.future, true);
    assert.equal(dec.comment, "after", "a comment later in the year is kept");
    assert.equal(y.find(e => e.month === 202611).future, undefined);
}
console.log("Period tests passed");
