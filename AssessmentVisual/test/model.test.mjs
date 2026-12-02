import { AssessmentModel, applySaved, norm, parseCategories, rowId } from "../.tmp/test/model.js";
import { ValueFormat, keyText, parseIsoDateTime, hasTime, clockText, dateTimeText } from "../.tmp/test/format.js";
import assert from "node:assert/strict";

const src = (keys, category = null, comment = null) => ({ keys, cells: keys, sort: keys, category, comment });

// helpers
assert.equal(norm("  "), null);
assert.equal(norm(" a "), "a");
assert.deepEqual(parseCategories("Justert; Ikke justert;;Kan ikke justeres ; Justert"), ["Justert", "Ikke justert", "Kan ikke justeres"]);
assert.equal(keyText(new Date(2026, 0, 5)), "2026-01-05");
assert.equal(keyText(2026), "2026");
assert.equal(keyText(null), "(Blank)");

// model basics
const m = new AssessmentModel([src(["P1", "2026"], "Justert", "ok"), src(["P2", "2026"]), src(["P2", "2026"], "Ikke justert")]);
const p1 = rowId(["P1", "2026"]), p2 = rowId(["P2", "2026"]);
assert.equal(m.rows.length, 2, "duplicate keys are merged");
assert.equal(m.category(p2), "Ikke justert", "stored value wins over blank duplicate");
assert.equal(m.changeCount, 0);

m.setCategory(p1, "Kan ikke justeres");
m.setComment(p2, "  sjekk  ");
assert.equal(m.changeCount, 2);
assert.equal(m.comment(p2), "sjekk");
m.setCategory(p1, "Justert");
assert.equal(m.isDirty(p1), false, "back to original is not a change");

m.setComment(p1, "");
m.setCategory(p1, "");
const payload = m.buildPayload("b", "Ratejustering", "ola@x.no");
assert.equal(payload.context, "Ratejustering");
assert.deepEqual(payload.rows.find(r => r.keys[0] === "P1"),
    { keys: ["P1", "2026"], category: null, comment: null, originalCategory: "Justert", originalComment: "ok" });

// carry edits over a refresh
const fresh = new AssessmentModel([src(["P1", "2026"], "Ikke justert", "ok"), src(["P2", "2026"], "Ikke justert", "sjekk")]);
fresh.carryEditsFrom(m);
assert.equal(fresh.isDirty(p2), false, "edit equal to new stored value is dropped");
assert.equal(fresh.isDirty(p1), true);
assert.equal(fresh.buildPayload("b", "c", null).rows[0].originalCategory, "Justert", "original kept without rebase");

const rebased = new AssessmentModel([src(["P1", "2026"], "Ikke justert", "ok")]);
rebased.carryEditsFrom(m, new Set([p1]));
assert.equal(rebased.buildPayload("b", "c", null).rows[0].originalCategory, "Ikke justert", "conflict rows rebase");

// rebase keeps the other user's value in fields this user did not touch
const a = new AssessmentModel([src(["P9"], null, null)]);
a.setCategory(rowId(["P9"]), "Justert");
const b = new AssessmentModel([src(["P9"], "Ikke justert", "fra Per")]);
b.carryEditsFrom(a, new Set([rowId(["P9"])]));
assert.deepEqual(b.buildPayload("x", "c", null).rows[0],
    { keys: ["P9"], category: "Justert", comment: "fra Per", originalCategory: "Ikke justert", originalComment: "fra Per" });

// edits on filtered-away rows survive and are counted
const filtered = new AssessmentModel([src(["P2", "2026"], "Ikke justert")]);
filtered.carryEditsFrom(m);
assert.equal(filtered.hiddenChangeCount, 1);
assert.deepEqual(filtered.buildPayload("b", "c", null).rows.find(r => r.keys[0] === "P1").keys, ["P1", "2026"]);

m.discard();
assert.equal(m.changeCount, 0);

// ISO date/time from a measure is UTC: converted to local time; no zone = parts as they are
{
    const d = parseIsoDateTime("2026-12-01T09:01:00.000Z");
    assert.equal(d.getTime(), Date.UTC(2026, 11, 1, 9, 1));
    assert.equal(parseIsoDateTime("2026-12-01T10:01:00+01:00").getTime(), Date.UTC(2026, 11, 1, 9, 1));
    assert.equal(parseIsoDateTime("2026-12-01T09:01:00:000Z").getTime(), Date.UTC(2026, 11, 1, 9, 1), "colon before ms");
    const local = parseIsoDateTime("2026-12-01T06:45:46");
    assert.equal(local.getHours(), 6);
    assert.equal(new ValueFormat("nb-NO").format(local), "01.12.2026 06:45");
    assert.equal(new ValueFormat("nb-NO").format(parseIsoDateTime("2026-11-30T00:00:00")), "30.11.2026");
    assert.equal(hasTime(parseIsoDateTime("2026-11-30T00:00:00")), false);
    assert.equal(parseIsoDateTime("Faktureres 2026-12-01"), null);
    assert.equal(parseIsoDateTime(202611), null);
    assert.equal(clockText(new Date(2026, 11, 1, 9, 41, 28)), "09:41");
    assert.equal(dateTimeText(new Date(2026, 11, 1, 9, 41)), "01.12.2026 09:41");
}

// value format
const f = new ValueFormat("en-US");
assert.equal(f.format(1234.5, "#,0"), "1,235");
assert.equal(f.format(0.125, "0.0 %"), "12.5%");
assert.equal(f.format(1234.567, "#,0.00"), "1,234.57");
assert.equal(f.format(null), "");
assert.equal(f.format("abc"), "abc");

// snapshot amount: sent only when the field is in use; current value wins; kept for filtered-away rows
{
    const withAmt = (keys, amount) => ({ ...src(keys), amount });
    const m = new AssessmentModel([withAmt(["202611", "100"], 1250000), withAmt(["202611", "200"], null), src(["202611", "300"])]);
    m.setComment(rowId(["202611", "100"]), "Faktureres i desember");
    m.setComment(rowId(["202611", "200"]), "Ingen saldo");
    m.setComment(rowId(["202611", "300"]), "Uten felt");
    const rows = m.buildPayload("b", "WIP", null).rows;
    assert.equal(rows.find(r => r.keys[1] === "100").amount, 1250000);
    assert.equal(rows.find(r => r.keys[1] === "200").amount, null);
    assert.equal("amount" in rows.find(r => r.keys[1] === "300"), false, "no amount without the field");

    const refreshed = new AssessmentModel([withAmt(["202611", "100"], 1300000)]);
    refreshed.carryEditsFrom(m);
    const after = refreshed.buildPayload("b", "WIP", null).rows;
    assert.equal(after.find(r => r.keys[1] === "100").amount, 1300000, "fresh amount after refresh");
    assert.equal(after.find(r => r.keys[1] === "200").amount, null, "filtered-away row keeps its amount");

    m.revert(rowId(["202611", "100"]));
    assert.equal(m.buildPayload("b", "WIP", null).rows.length, 2);
}

// detail values: sent only with the field; kept for filtered-away rows
{
    const d = [{ label: "Gross WIP 0-30 Days", value: 770000 }, { label: "Net On Account", value: null }];
    const m = new AssessmentModel([{ ...src(["202611", "100"]), details: d }, src(["202611", "300"])]);
    m.setComment(rowId(["202611", "100"]), "a");
    m.setComment(rowId(["202611", "300"]), "b");
    let rows = m.buildPayload("b", "WIP", null).rows;
    assert.deepEqual(rows.find(r => r.keys[1] === "100").details, d);
    assert.equal("details" in rows.find(r => r.keys[1] === "300"), false, "no details without the field");
    const other = new AssessmentModel([src(["202611", "999"])]);
    other.carryEditsFrom(m);
    rows = other.buildPayload("b", "WIP", null).rows;
    assert.deepEqual(rows.find(r => r.keys[1] === "100").details, d, "filtered-away row keeps its details");
}

// snapshot date: sent only with the Statusdato field; kept for rows filtered away by a date change
{
    const at = (keys, date) => ({ ...src(keys), amount: 10, snapshotDate: date });
    const m = new AssessmentModel([at(["202611", "100"], "2026-11-30"), src(["202611", "300"])]);
    m.setComment(rowId(["202611", "100"]), "a");
    m.setComment(rowId(["202611", "300"]), "b");
    let rows = m.buildPayload("b", "WIP", null).rows;
    assert.equal(rows.find(r => r.keys[1] === "100").snapshotDate, "2026-11-30");
    assert.equal("snapshotDate" in rows.find(r => r.keys[1] === "300"), false);
    const oct = new AssessmentModel([at(["202610", "100"], "2026-10-31")]);
    oct.carryEditsFrom(m);
    rows = oct.buildPayload("b", "WIP", null).rows;
    assert.equal(rows.find(r => r.keys[0] === "202611").snapshotDate, "2026-11-30", "november edit keeps its date");
}

// markSaved keeps the saved values on screen
{
    const m = new AssessmentModel([src(["P1"], null, null)]);
    m.setComment(rowId(["P1"]), "Ny");
    m.markSaved();
    assert.equal(m.changeCount, 0);
    assert.equal(m.comment(rowId(["P1"])), "Ny", "saved value shown, not the old stored value");
}

// applySaved: overlay while the data is stale, drop once it shows anything else
{
    const saved = new Map([[rowId(["P1"]), { category: null, comment: "Ny", originalCategory: null, originalComment: null }]]);
    const stale = [src(["P1"], null, null), src(["P2"], null, "x")];
    assert.equal(applySaved(stale, saved), 1);
    assert.equal(stale[0].comment, "Ny");
    assert.equal(stale[1].comment, "x", "other rows untouched");
    assert.equal(saved.size, 1, "kept while stale");

    const fresh = [src(["P1"], null, "Ny")];
    assert.equal(applySaved(fresh, saved), 0);
    assert.equal(saved.size, 0, "dropped once the data has it");

    const saved2 = new Map([[rowId(["P1"]), { category: null, comment: "Ny", originalCategory: null, originalComment: null }]]);
    const other = [src(["P1"], null, "Endret av Per")];
    assert.equal(applySaved(other, saved2), 0);
    assert.equal(other[0].comment, "Endret av Per", "a later change by someone else wins");

    const saved3 = new Map([[rowId(["P1"]), { category: null, comment: null, originalCategory: null, originalComment: "Gammel" }]]);
    const cleared = [src(["P1"], null, "Gammel")];
    applySaved(cleared, saved3);
    assert.equal(cleared[0].comment, null, "a cleared row stays cleared while the data is stale");
}

console.log("All tests passed");
