"use strict";
// node test/writeback.test.js - validation and handler wiring without a database
const assert = require("assert/strict");
const { validatePayload, saveHandler } = require("../src/lib/writeback");

const base = { batchId: "0b6f6f6e-1111-4222-8333-944455556666", context: "WIP",
               rows: [{ keys: ["202611", "100234"], comment: "x", category: null, originalCategory: null, originalComment: null }] };
const withRow = patch => ({ ...base, rows: [{ ...base.rows[0], ...patch }] });

assert.equal(validatePayload(base), null);
assert.equal(validatePayload(base, { keyCount: 2 }), null);
assert.equal(validatePayload(withRow({ amount: 1250000.5 }), { keyCount: 2 }), null);
assert.equal(validatePayload(withRow({ amount: null }), { keyCount: 2 }), null);
assert.match(validatePayload(withRow({ amount: "12" })), /amount/);
assert.match(validatePayload(withRow({ amount: Infinity })), /amount/);
assert.match(validatePayload(withRow({ amount: 1e16 })), /amount/);
assert.equal(validatePayload(withRow({ snapshotDate: "2026-11-30" }), { keyCount: 2 }), null);
assert.equal(validatePayload(withRow({ snapshotDate: null }), { keyCount: 2 }), null);
assert.match(validatePayload(withRow({ snapshotDate: "2026-02-30" })), /snapshotDate/);
assert.match(validatePayload(withRow({ snapshotDate: "30.11.2026" })), /snapshotDate/);
assert.equal(validatePayload(withRow({ details: [{ label: "Gross WIP 0-30 Days", value: 770000 }, { label: "Net On Account", value: null }] })), null);
assert.equal(validatePayload(withRow({ details: null })), null);
assert.match(validatePayload(withRow({ details: { a: 1 } })), /details/);
assert.match(validatePayload(withRow({ details: [{ label: "", value: 1 }] })), /label/);
assert.match(validatePayload(withRow({ details: [{ label: "x", value: "1" }] })), /number/);
assert.match(validatePayload(withRow({ details: [{ label: "x".repeat(199), value: 1 }].concat(Array(19).fill({ label: "y".repeat(199), value: 1 })) })), /too long/);
assert.match(validatePayload(withRow({ keys: ["202611"] }), { keyCount: 2 }), /exactly 2/);
assert.match(validatePayload(withRow({ keys: ["202611", " "] }), { keyCount: 2 }), /exactly 2/);
assert.equal(validatePayload(withRow({ keys: ["P1"] })), null, "assessment endpoint still accepts one key");
assert.match(validatePayload({}), /batchId/);

(async () => {
  const handler = saveHandler({ name: "t", procedure: "dbo.x", contextParam: "Report", keyCount: 2 });
  const req = body => ({ method: "POST", headers: new Map(), json: async () => body });
  const ctx = { log() {}, error() {} };
  let res = await handler(req({}), ctx);
  assert.equal(res.status, 400);
  assert.match(res.body, /batchId/, "the visual's connection test expects 'batchId' in the 400");
  assert.equal(res.headers["Access-Control-Allow-Origin"], "*");
  res = await handler({ method: "OPTIONS" }, ctx);
  assert.equal(res.status, 204);

  // both function files load and register
  const registered = [];
  const fa = require("@azure/functions");
  const orig = fa.app.http;
  fa.app.http = (n, o) => registered.push([n, o.route]);
  require("../src/functions/saveAssessment");
  require("../src/functions/saveDriftOppdrag");
  fa.app.http = orig;
  assert.deepEqual(registered, [["saveAssessment", "assessment/save"], ["saveDriftOppdrag", "driftoppdrag/save"]]);
  console.log("Function tests passed");
})().catch(e => { console.error(e); process.exit(1); });
