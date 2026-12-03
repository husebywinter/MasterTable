import { createRequire } from "node:module";
import assert from "node:assert/strict";
const require = createRequire(import.meta.url);
const { parseHistory, shortMonth, ROW_SEP, FIELD_SEP, parseDaily } = require("../.tmp/test/history.js");

// v1.20: Daily values
{
    const v = ["2026-10-15", "1000", "600", "-20"].join(FIELD_SEP) + ROW_SEP + ["2026-10-16", "", "1"].join(FIELD_SEP) + ROW_SEP + ["bad", "1"].join(FIELD_SEP)
        + ROW_SEP + ["2026-10-17", "1100,5", "", "x"].join(FIELD_SEP);
    const d = parseDaily(v, ["0-30", "Net On Account"]);
    assert.deepEqual([...d.keys()], ["2026-10-15", "2026-10-17"]);
    assert.equal(d.get("2026-10-15").amount, 1000);
    assert.deepEqual(d.get("2026-10-15").details, [{ label: "0-30", value: 600 }, { label: "Net On Account", value: -20 }]);
    assert.equal(d.get("2026-10-17").amount, 1100.5);
    assert.deepEqual(d.get("2026-10-17").details.map(x => x.value), [null, null]);
    assert.equal(parseDaily(null, []).size, 0);
    console.log("daily values tests passed");
}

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

// Revisions: versions per month, newest first; removals from the zero-length version or a gap
{
    const { parseRevisions } = require("../.tmp/test/history.js");
    const r = (...f) => f.join(FIELD_SEP);
    const v = [
        r("202611", "2026-11-28T14:02:00", "2026-12-01T10:15:00", "torgeir", "130000", "False", "", "Sendt tilbud"),
        r("202611", "2026-12-01T10:15:00", "9999-12-31T23:59:59", "kari", "142500", "False", "", "Venter på avtale"),
        r("202611", "2026-11-21T09:40:00", "2026-11-28T14:02:00", "torgeir", "100000", "False", "", "Lavere pris"),
        r("202610", "2026-10-05T08:00:00", "2026-10-20T12:00:00", "ola", "90000", "False", "", "Gammel"),
        r("202610", "2026-10-20T12:00:00", "2026-10-20T12:00:00", "per", "90000", "True", "", "Gammel"),
        r("202609", "2026-09-05T08:00:00", "2026-09-07T08:00:00", "ola", "", "0", "", "Uten stempel")
    ].join(ROW_SEP);
    const m = parseRevisions(v);
    assert.deepEqual(m.get(202611).map(x => x.comment), ["Venter på avtale", "Sendt tilbud", "Lavere pris"]);
    assert.equal(m.get(202611).some(x => x.removed), false);
    const oct = m.get(202610);
    assert.equal(oct[0].removed, true);
    assert.equal(oct[0].by, "per");
    assert.equal(oct[1].comment, "Gammel");
    assert.equal(oct.length, 2);
    const sep = m.get(202609);
    assert.equal(sep[0].removed, true);
    assert.equal(sep[0].by, null);
    assert.equal(sep[0].at.getDate(), 7);
    assert.equal(parseRevisions(null).size, 0);
    console.log("revision tests passed");
}

// Cleared months come back in the timeline from Revisions
{
    const { parseRevisions, withRemoved } = require("../.tmp/test/history.js");
    const r = (...f) => f.join(FIELD_SEP);
    const revs = parseRevisions([
        r("202612", "2026-12-02T08:00:00", "2026-12-03T09:00:00", "ola", "1", "False", "", "x"),
        r("202612", "2026-12-03T09:00:00", "2026-12-03T09:00:00", "per", "1", "True", "", "x"),
        r("202611", "2026-12-01T10:19:00", "9999-12-31T23:59:59", "kari", "100", "False", "", "Ny")
    ].join(ROW_SEP));
    const hist = parseHistory(row("202611", "2026-12-01T10:19:00", "kari", "100", "", "2026-11-30", "Ny"));
    const all = withRemoved(hist, revs, 12);
    assert.deepEqual(all.map(e => [e.month, !!e.removed, e.latest]), [[202611, false, false], [202612, true, true]]);
    assert.equal(all[1].by, "per");
    console.log("removed-month tests passed");
}

// v1.6.1 revisions with report date; v1.6 format still read
{
    const { parseRevisions } = require("../.tmp/test/history.js");
    const r = (...f) => f.join(FIELD_SEP);
    const n = parseRevisions(r("202611", "2026-12-01T10:15:00", "9999-12-31T23:59:59", "kari", "100", "False", "2026-11-30", "", "Ny"));
    assert.equal(n.get(202611)[0].comment, "Ny");
    assert.equal(n.get(202611)[0].snapshotDate.getDate(), 30);
    const o = parseRevisions(r("202611", "2026-12-01T10:15:00", "9999-12-31T23:59:59", "kari", "100", "False", "", "Gammel"));
    assert.equal(o.get(202611)[0].comment, "Gammel");
    assert.equal(o.get(202611)[0].snapshotDate, null);
    console.log("revision report-date tests passed");
}

// Missing report date: from another version of the month, else end of month
{
    const { parseRevisions, fillReportDates } = require("../.tmp/test/history.js");
    const r = (...f) => f.join(FIELD_SEP);
    const hist = parseHistory([row("202612", "2027-01-02T08:00:00", "a", "1", "", "", "x"), row("202611", "2026-12-01T08:00:00", "a", "1", "", "", "y")].join(ROW_SEP));
    const revs = parseRevisions(r("202611", "2026-11-20T08:00:00", "2026-12-01T08:00:00", "a", "1", "False", "2026-11-19", "", "old"));
    const f = fillReportDates(hist, revs);
    assert.equal(f[0].snapshotDate.getDate(), 19);
    assert.equal(!!f[0].assumedDate, false);
    assert.equal(f[1].snapshotDate.getDate(), 31);
    assert.equal(f[1].snapshotDate.getMonth(), 11);
    assert.equal(f[1].assumedDate, true);
    console.log("report-date fallback tests passed");
}

// Older months grouped by quarter
{
    const { groupOlder, quarterLabel } = require("../.tmp/test/history.js");
    assert.equal(quarterLabel(202602), "Q1 26");
    assert.equal(quarterLabel(202512), "Q4 25");
    const months = [202507, 202509, 202510, 202512, 202601, 202603, 202604, 202605, 202606];
    const entries = months.map(m => ({ month: m }));
    const g = groupOlder(entries, 3);
    assert.deepEqual(g.map(x => x.kind === "quarter" ? `${x.label}:${x.entries.length}` : x.entry.month),
        ["Q3 25:2", "Q4 25:2", "Q1 26:2", 202604, 202605, 202606]);
    assert.equal(groupOlder(entries, 0).every(x => x.kind === "month"), true);
    // Cut inside Q2 26 (Apr | May, Jun): Apr stays a single month
    assert.deepEqual(groupOlder(entries, 2).map(x => x.kind === "quarter" ? x.label : x.entry.month),
        ["Q3 25", "Q4 25", "Q1 26", 202604, 202605, 202606]);
    assert.equal(groupOlder(entries.slice(0, 2), 6).every(x => x.kind === "month"), true);
    console.log("quarter tests passed");
}

// Timeline from Revisions when Historikk is empty; Historikk wins when both have the month
{
    const { parseRevisions, buildTimeline } = require("../.tmp/test/history.js");
    const r = (...f) => f.join(FIELD_SEP);
    const revs = parseRevisions([
        r("202611", "2026-12-01T10:15:00", "9999-12-31T23:59:59", "kari", "142500", "0", "2026-11-30", "", "Venter"),
        r("202611", "2026-11-28T14:02:00", "2026-12-01T10:15:00", "torgeir", "130000", "0", "2026-11-30", "", "Tilbud"),
        r("202610", "2026-11-03T08:40:00", "9999-12-31T23:59:59", "kari", "120000", "0", "2026-10-31", "", "Rapport"),
        r("202609", "2026-10-02T13:20:00", "2026-10-05T08:00:00", "ola", "100000", "0", "2026-09-30", "", "Borte"),
        r("202609", "2026-10-05T08:00:00", "2026-10-05T08:00:00", "per", "100000", "1", "", "", "Borte")
    ].join(ROW_SEP));
    const hidden = buildTimeline([], revs, 36, true);
    assert.deepEqual(hidden.map(e => [e.month, e.comment, e.delta, e.latest]), [[202610, "Rapport", null, false], [202611, "Venter", 22500, true]]);
    const shown = buildTimeline([], revs, 36, false);
    assert.deepEqual(shown.map(e => [e.month, !!e.removed]), [[202609, true], [202610, false], [202611, false]]);
    assert.equal(shown[0].by, "per");
    const hist = parseHistory(row("202611", "2026-12-01T10:15:00", "kari", "142500", "", "2026-11-30", "Fra Historikk"));
    assert.equal(buildTimeline(hist, revs, 36, true).find(e => e.month === 202611).comment, "Fra Historikk");
    console.log("timeline-from-revisions tests passed");
}

// v1.9: details (JSON) before the comment, in both fields; older formats still read
{
    const { parseHistory, parseRevisions, parseDetails, buildTimeline, ROW_SEP, FIELD_SEP } = require("../.tmp/test/history.js");
    const F = FIELD_SEP;
    const json = JSON.stringify([{ label: "Gross WIP 0-30 Days", value: 770000 }, { label: "Net On Account", value: null }]);
    const h = parseHistory(["202611", "2026-12-01T10:19:00", "a@x.no", "410000", "", "2026-11-30", json, "Hours [approved]"].join(F));
    assert.equal(h[0].comment, "Hours [approved]");
    assert.deepEqual(h[0].details, [{ label: "Gross WIP 0-30 Days", value: 770000 }, { label: "Net On Account", value: null }]);
    const empty = parseHistory(["202611", "2026-12-01T10:19:00", "a@x.no", "1", "", "2026-11-30", "", "c"].join(F));
    assert.equal(empty[0].comment, "c");
    assert.deepEqual(empty[0].details, []);
    const old = parseHistory(["202611", "2026-12-01T10:19:00", "a@x.no", "1", "", "2026-11-30", "Old comment"].join(F));
    assert.equal(old[0].comment, "Old comment");
    assert.deepEqual(old[0].details, []);

    const r = parseRevisions([
        ["202611", "2026-12-01T08:00:00", "2026-12-01T10:19:00", "a", "1", "0", "2026-11-30", "", json, "first"].join(F),
        ["202611", "2026-12-01T10:19:00", "9999-12-31T00:00:00", "a", "2", "0", "2026-11-30", "", "", "second"].join(F)
    ].join(ROW_SEP)).get(202611);
    assert.equal(r[0].comment, "second");
    assert.deepEqual(r[0].details, []);
    assert.equal(r[1].comment, "first");
    assert.equal(r[1].details.length, 2);
    const oldRev = parseRevisions(["202611", "2026-12-01T08:00:00", "9999-12-31T00:00:00", "a", "1", "0", "2026-11-30", "", "only"].join(F)).get(202611);
    assert.equal(oldRev[0].comment, "only");

    // Timeline from Revisions keeps the details
    const t = buildTimeline([], parseRevisions(["202611", "2026-12-01T08:00:00", "9999-12-31T00:00:00", "a", "1", "0", "2026-11-30", "", json, "x"].join(F)));
    assert.equal(t[0].details.length, 2);

    assert.deepEqual(parseDetails("not json"), []);
    assert.deepEqual(parseDetails('{"a":1}'), []);
    assert.deepEqual(parseDetails('[{"label":"A","value":"1"},{"value":2},null]'), [{ label: "A", value: null }]);
    console.log("details tests passed");
}

// v1.16.1: a cleared month still shows the report's amount and age split (and the change)
{
    const { buildTimeline } = require("../.tmp/test/history.js");
    const revs = new Map([[202609, [
        { at: new Date(2026, 11, 1, 9), by: "torw", amount: null, snapshotDate: null, category: null, details: [], comment: null, removed: true },
        { at: new Date(2026, 9, 1), by: "torw", amount: 100, snapshotDate: new Date(2026, 8, 30), category: null, details: [], comment: "x", removed: false }]]]);
    const det = [{ label: "Gross WIP 0-30 Days", value: 50 }, { label: "Net On Account", value: -5 }];
    const values = new Map([[202608, { amount: 90, details: det }], [202609, { amount: 110, details: det }], [202610, { amount: 120, details: det }]]);
    const t = buildTimeline([], revs, 36, false, { from: 202608, to: 202610, current: 202610, values });
    const sep = t.find(e => e.month === 202609);
    assert.equal(sep.removed, true, "the month is still marked as cleared");
    assert.equal(sep.amount, 110, "a cleared month shows the report's amount");
    assert.equal(sep.details.length, 2, "and the age split");
    assert.equal(t.find(e => e.month === 202610).delta, 10, "the next month's change is from the cleared month");
    console.log("cleared-month values tests passed");
}
