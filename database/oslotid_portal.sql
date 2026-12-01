-- Oslo-tid i vw_Assessment og vw_AssessmentHistory (Ratejustering m.fl.).
-- Kjør i Query editor. Endrer bare viewene; tabellen lagrer fortsatt UTC.
-- Driftsrapport Oppdrag får det samme ved å kjøre driftoppdrag_portal.sql på nytt.

EXEC(N'CREATE OR ALTER VIEW dbo.vw_Assessment AS
SELECT a.Context, a.Key1, a.Key2, a.Key3,
       CONCAT_WS(N''|'', a.Key1, NULLIF(a.Key2, N''''), NULLIF(a.Key3, N'''')) AS RowKey,
       a.Category, c.SortOrder AS CategorySort, a.Comment,
       a.ModifiedBy, CAST(a.ValidFrom AT TIME ZONE ''UTC'' AT TIME ZONE ''W. Europe Standard Time'' AS DATETIME2(0)) AS ModifiedAt
FROM dbo.Assessment a
LEFT JOIN dbo.AssessmentCategory c ON c.Code = a.Category;');
EXEC(N'CREATE OR ALTER VIEW dbo.vw_AssessmentHistory AS
SELECT a.Context, a.Key1, a.Key2, a.Key3,
       CONCAT_WS(N''|'', a.Key1, NULLIF(a.Key2, N''''), NULLIF(a.Key3, N'''')) AS RowKey,
       a.Category, a.Comment, a.ModifiedBy, a.BatchId,
       CAST(a.ValidFrom AT TIME ZONE ''UTC'' AT TIME ZONE ''W. Europe Standard Time'' AS DATETIME2(0)) AS ValidFrom,
       CASE WHEN a.ValidTo >= ''9999-12-31'' THEN a.ValidTo ELSE CAST(a.ValidTo AT TIME ZONE ''UTC'' AT TIME ZONE ''W. Europe Standard Time'' AS DATETIME2(0)) END AS ValidTo
FROM dbo.Assessment FOR SYSTEM_TIME ALL a;');

SELECT TOP 10 Context, RowKey, Comment, ModifiedBy, ModifiedAt FROM dbo.vw_Assessment ORDER BY ModifiedAt DESC;
