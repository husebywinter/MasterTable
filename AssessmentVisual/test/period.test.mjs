import { createRequire } from "node:module";
import assert from "node:assert/strict";
const require = createRequire(import.meta.url);
const { toDate, monthKey, monthName, statusText, parsePrevious, previousLabel, isoDate } = require("../.tmp/test/period.js");

const d = toDate(new Date(2026, 10, 30));
assert.equal(monthKey(d), 202611);
assert.equal(monthKey(toDate("2026-10-31T00:00:00")), 202610);
assert.equal(monthKey(toDate("2026-01-05")), 202601);
assert.equal(toDate(null), null);
assert.equal(toDate("tull"), null);
assert.equal(monthName(202611), "November 2026");
assert.equal(statusText(d), "Status as of 30.11.2026 · November 2026");

assert.deepEqual(parsePrevious("202610|Venter på endringsordre"), { text: "Venter på endringsordre", month: 202610 });
assert.deepEqual(parsePrevious("Bare tekst"), { text: "Bare tekst", month: null });
assert.equal(parsePrevious(null), null);
assert.equal(parsePrevious("202610|  "), null);
assert.equal(previousLabel({ text: "x", month: 202610 }, 202611), "Oct: x");
assert.equal(previousLabel({ text: "x", month: 202512 }, 202601), "Dec 2025: x");
assert.equal(previousLabel({ text: "x", month: null }, 202611), "Last: x");
assert.equal(isoDate(new Date(2026, 10, 30)), "2026-11-30");
assert.equal(isoDate(new Date(2026, 0, 5)), "2026-01-05");
// status date as UTC text: local midnight 01.12 in Oslo arrives as 30.11 23:00Z
{
    const iso = new Date(2026, 11, 1).toISOString();
    assert.equal(monthKey(toDate(iso)), 202612);
    assert.equal(toDate(iso).getDate(), 1);
}
console.log("Period tests passed");
