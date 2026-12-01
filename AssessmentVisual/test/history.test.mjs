import { createRequire } from "node:module";
import assert from "node:assert/strict";
const require = createRequire(import.meta.url);
const { parseHistory, shortMonth, ROW_SEP, FIELD_SEP } = require("../.tmp/test/history.js");

const row = (...f) => f.join(FIELD_SEP);
const v = [
    row("202611", "2026-12-01T10:15:00", "kari@firma.no", "142500", "", "Venter på signert avtale"),
    row("202609", "2026-10-02T13:20:00", "ola@firma.no", "85000", "Low", "Første møte"),
    row("202610", "2026-11-03T08:40:00", "torgeir@firma.no", "130000,5", "", "Sendt tilbud"),
    row("tull", "", "", "", "", "ignoreres"),
    row("202608", "", "", "", "", "")   // no content
].join(ROW_SEP);

const h = parseHistory(v, 12);
assert.deepEqual(h.map(e => e.month), [202609, 202610, 202611]);
assert.equal(h[0].delta, null);
assert.equal(h[0].category, "Low");
assert.equal(h[1].amount, 130000.5);
assert.equal(h[1].delta, 45000.5);
assert.equal(h[2].delta, 12499.5);
assert.equal(h[2].latest, true);
assert.equal(h[1].latest, false);
assert.equal(h[2].by, "kari@firma.no");
assert.equal(h[2].at.getHours(), 10);
assert.equal(h[2].at.getDate(), 1);

// Newest N; delta still against the month before
const last = parseHistory(v, 1);
assert.equal(last.length, 1);
assert.equal(last[0].month, 202611);
assert.equal(last[0].delta, 12499.5);

// Separator inside the comment stays in the comment
assert.equal(parseHistory(row("202611", "", "", "", "", "a", "b"))[0].comment, `a${FIELD_SEP}b`);
assert.deepEqual(parseHistory(null), []);
assert.deepEqual(parseHistory(""), []);
// v1.4.1: snapshot date before the comment
const n = parseHistory([row("202611", "2026-12-01T10:19:00", "kari", "100", "", "2026-11-30", "Ny"), row("202610", "", "", "", "", "", "Uten dato")].join(ROW_SEP));
assert.equal(n[1].comment, "Ny");
assert.equal(n[1].snapshotDate.getDate(), 30);
assert.equal(n[0].snapshotDate, null);
assert.equal(n[0].comment, "Uten dato");
assert.equal(h[0].snapshotDate, null);   // v1.4 format
assert.equal(shortMonth(202611), "Nov 26");
assert.equal(shortMonth(203001), "Jan 30");
console.log("history tests passed");
