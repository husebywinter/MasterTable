"use strict";

// Driftsrapport Oppdrag: comments per report x month x customer, with the
// amount the user saw (row.amount, from the visual's "Snapshot-beløp" field).
// POST /api/driftoppdrag/save -> dbo.usp_SaveDriftOppdragComments (see database/driftoppdrag.sql)
// Kontekst in the visual = report code: WIP | Kundefordringer | OppNedskrivning | Risiko.
// Radnøkkel = month (YYYYMM) and customer number.

const { app } = require("@azure/functions");
const { saveHandler } = require("../lib/writeback");

app.http("saveDriftOppdrag", {
  methods:   ["POST", "OPTIONS"],
  authLevel: "function",
  route:     "driftoppdrag/save",
  handler:   saveHandler({
    name:         "saveDriftOppdrag",
    procedure:    "dbo.usp_SaveDriftOppdragComments",
    contextParam: "Report",
    keyCount:     2,
  }),
});
