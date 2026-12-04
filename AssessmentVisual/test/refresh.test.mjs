import { createRequire } from "node:module";
import assert from "node:assert/strict";
const require = createRequire(import.meta.url);
const { buildRefreshFilter, parseQueryName, hasIllegalXml, parseColumnRef, buildDateFilter, buildKeyFilter } = require("../.tmp/test/refresh.js");

assert.deepEqual(parseQueryName("Fakta.Kundenummer"), { table: "Fakta", column: "Kundenummer" });
assert.deepEqual(parseQueryName("'Dato tabell'.MonthKey"), { table: "Dato tabell", column: "MonthKey" });
assert.equal(parseQueryName("Sum(Fakta.WIP)"), null);
assert.equal(parseQueryName(undefined), null);

const month = { queryName: "Dato.MonthKey", type: { integer: true, numeric: true } };
const cust = { queryName: "Kunde.Kundenummer", type: { text: true } };

// text key preferred, marker changes each time
const a = buildRefreshFilter([month, cust], 1), b = buildRefreshFilter([month, cust], 2);
assert.deepEqual(a.target, { table: "Kunde", column: "Kundenummer" });
assert.equal(a.conditions[0].operator, "DoesNotContain");
assert.notEqual(JSON.stringify(a), JSON.stringify(b), "a new query each time");
assert.equal(a.filterType, 0);

// numeric only
const n = buildRefreshFilter([month], 3);
assert.equal(n.conditions[0].operator, "GreaterThan");
assert.ok(n.conditions[0].value < -1e12);

// nothing usable
assert.equal(buildRefreshFilter([{ queryName: "Sum(x.y)", type: { numeric: true } }], 1), null);
// no characters that XML rejects (published reports store the filter)
assert.equal(hasIllegalXml(JSON.stringify(a)), false);
assert.equal(hasIllegalXml(JSON.stringify({ value: String.fromCharCode(1) + "r7" })), true);
assert.equal(hasIllegalXml("tab" + String.fromCharCode(9) + "line" + String.fromCharCode(10)), false);
// v1.43: the Compare dates filter
assert.deepEqual(parseColumnRef("CompareDato[DatoNr]"), { table: "CompareDato", column: "DatoNr" });
assert.deepEqual(parseColumnRef(" 'Compare dato' [Dato Nr] "), { table: "Compare dato", column: "Dato Nr" });
assert.equal(parseColumnRef(""), null);
assert.equal(parseColumnRef("CompareDato.DatoNr"), null);
const df = buildDateFilter("CompareDato[DatoNr]", ["2026-11-30", "2026-11-17", "2026-11-17", "x"]);
assert.deepEqual(df.target, { table: "CompareDato", column: "DatoNr" });
assert.equal(df.filterType, 1);
assert.deepEqual(df.values, [20261117, 20261130]);
assert.equal(buildDateFilter("", ["2026-11-30"]), null);
assert.equal(buildDateFilter("CompareDato[DatoNr]", []), null);
// v1.44: the Compare customer
assert.deepEqual(buildKeyFilter("CompareKunde[Kundenummer]", "100107", true).values, [100107]);
assert.deepEqual(buildKeyFilter("CompareKunde[Kundenummer]", "K-17", false).values, ["K-17"]);
assert.equal(buildKeyFilter("CompareKunde[Kundenummer]", null, true), null);
assert.equal(buildKeyFilter("", "100107", true), null);
console.log("Refresh tests passed");
