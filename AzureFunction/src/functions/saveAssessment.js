"use strict";

// Row-level save for the Vurderingstabell visual (AssessmentVisual).
// POST /api/assessment/save -> dbo.usp_SaveAssessments (see database/assessment.sql)

const { app } = require("@azure/functions");
const { saveHandler } = require("../lib/writeback");

app.http("saveAssessment", {
  methods:   ["POST", "OPTIONS"],
  authLevel: "function",
  route:     "assessment/save",
  handler:   saveHandler({ name: "saveAssessment", procedure: "dbo.usp_SaveAssessments", contextParam: "Context" }),
});
