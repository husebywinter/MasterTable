-- ============================================================
-- driftoppdrag_portal.sql - same as driftoppdrag.sql, but without GO lines,
-- so it can be run in one go in the Azure portal Query editor.
-- CREATE PROCEDURE / CREATE VIEW must be alone in a batch, so they are
-- run through EXEC(). Generated from driftoppdrag.sql - edit that file.
-- ============================================================

-- ============================================================
-- Driftsrapport Oppdrag - comments with amount snapshot
--
--  * One row per report x month x customer
--      Report     : WIP | Kundefordringer | OppNedskrivning | Risiko
--      MonthKey   : YYYYMM as integer, e.g. 202611
--      CustomerNo : customer number as text
--  * Editable: Category and Comment. Amount is the figure the user saw
--    (the visual's "Snapshot-beløp" field) when the row was last saved.
--  * System-versioned temporal table: every change/delete is kept in history
--  * Same save contract as usp_SaveAssessments (idempotent BatchId), but
--    no conflict check: the last save wins (history keeps the rest).
--
-- Separate from dbo.Assessment. Safe to re-run.
-- ============================================================

-- ── 1. Reports (the visual's Kontekst must be one of these codes) ─────────

IF OBJECT_ID('dbo.DriftOppdragReport') IS NULL
CREATE TABLE dbo.DriftOppdragReport (
    Code        NVARCHAR(50)    NOT NULL CONSTRAINT PK_DriftOppdragReport PRIMARY KEY,
    Name        NVARCHAR(100)   NOT NULL,
    SortOrder   INT             NOT NULL
);

INSERT INTO dbo.DriftOppdragReport (Code, Name, SortOrder)
SELECT v.Code, v.Name, v.SortOrder
FROM (VALUES (N'WIP',             N'WIP',                    1),
             (N'Kundefordringer', N'Kundefordringer',        2),
             (N'OppNedskrivning', N'Opp- og nedskrivninger', 3),
             (N'Risiko',          N'Risikoavsetninger',      4)) v (Code, Name, SortOrder)
WHERE NOT EXISTS (SELECT 1 FROM dbo.DriftOppdragReport r WHERE r.Code = v.Code);

-- ── 2. Categories (the list in the visual's Format › Kategorier must exist here) ──

IF OBJECT_ID('dbo.DriftOppdragCategory') IS NULL
CREATE TABLE dbo.DriftOppdragCategory (
    Code        NVARCHAR(50)    NOT NULL CONSTRAINT PK_DriftOppdragCategory PRIMARY KEY,
    SortOrder   INT             NOT NULL,
    IsActive    BIT             NOT NULL CONSTRAINT DF_DriftOppdragCategory_IsActive DEFAULT 1
);

INSERT INTO dbo.DriftOppdragCategory (Code, SortOrder)
SELECT v.Code, v.SortOrder
FROM (VALUES (N'Til oppfølging', 1), (N'Under arbeid', 2), (N'Avklart', 3)) v (Code, SortOrder)
WHERE NOT EXISTS (SELECT 1 FROM dbo.DriftOppdragCategory c WHERE c.Code = v.Code);

-- ── 3. Comments (temporal) ────────────────────────────────────────────────

IF OBJECT_ID('dbo.DriftOppdragComment') IS NULL
CREATE TABLE dbo.DriftOppdragComment (
    Report      NVARCHAR(50)    NOT NULL CONSTRAINT FK_DriftOppdragComment_Report REFERENCES dbo.DriftOppdragReport,
    MonthKey    INT             NOT NULL,
    CustomerNo  NVARCHAR(50)    NOT NULL,
    Category    NVARCHAR(50)    NULL CONSTRAINT FK_DriftOppdragComment_Category REFERENCES dbo.DriftOppdragCategory,
    Comment     NVARCHAR(2000)  NULL,
    Amount      DECIMAL(19,4)   NULL,
    SnapshotDate DATE           NULL,
    Details     NVARCHAR(4000)  NULL,
    ModifiedBy  NVARCHAR(200)   NOT NULL,
    BatchId     UNIQUEIDENTIFIER NOT NULL,
    ValidFrom   DATETIME2       GENERATED ALWAYS AS ROW START NOT NULL,
    ValidTo     DATETIME2       GENERATED ALWAYS AS ROW END   NOT NULL,
    PERIOD FOR SYSTEM_TIME (ValidFrom, ValidTo),
    CONSTRAINT PK_DriftOppdragComment PRIMARY KEY (Report, MonthKey, CustomerNo),
    CONSTRAINT CK_DriftOppdragComment_Month CHECK (MonthKey BETWEEN 200001 AND 209912 AND MonthKey % 100 BETWEEN 1 AND 12),
    CONSTRAINT CK_DriftOppdragComment_NotEmpty CHECK (Category IS NOT NULL OR Comment IS NOT NULL)
)
WITH (SYSTEM_VERSIONING = ON (HISTORY_TABLE = dbo.DriftOppdragCommentHistory));

-- Status date of the snapshot amount (added in v1.2; also on existing databases)
IF COL_LENGTH('dbo.DriftOppdragComment', 'SnapshotDate') IS NULL
    ALTER TABLE dbo.DriftOppdragComment ADD SnapshotDate DATE NULL;

-- Detail values at the time of the comment (added in v1.9): JSON array
-- [{"label":"Gross WIP 0-30 Days","value":770000}, ...] from the visual's "Detail values"
IF COL_LENGTH('dbo.DriftOppdragComment', 'Details') IS NULL
    ALTER TABLE dbo.DriftOppdragComment ADD Details NVARCHAR(4000) NULL;

-- ── 4. Save log ───────────────────────────────────────────────────────────

IF OBJECT_ID('dbo.DriftOppdragSaveBatch') IS NULL
CREATE TABLE dbo.DriftOppdragSaveBatch (
    BatchId     UNIQUEIDENTIFIER CONSTRAINT PK_DriftOppdragSaveBatch PRIMARY KEY,
    Report      NVARCHAR(50)    NOT NULL,
    SavedBy     NVARCHAR(200)   NOT NULL,
    SavedAt     DATETIME2       NOT NULL CONSTRAINT DF_DriftOppdragSaveBatch_SavedAt DEFAULT SYSUTCDATETIME(),
    Inserted    INT             NOT NULL,
    Updated     INT             NOT NULL,
    Deleted     INT             NOT NULL,
    Payload     NVARCHAR(MAX)   NULL
);

-- ── 5. Save procedure ─────────────────────────────────────────────────────
--
-- @Payload:
-- { "rows": [ { "keys": ["202611", "100234"], "amount": 1250000, "snapshotDate": "2026-11-30",
--               "category": "Til oppfølging", "comment": "Faktureres i desember",
--               "originalCategory": null, "originalComment": null } ] }
--
-- No conflict check: the last save wins, also over another user's row
-- (the earlier version stays in the history table). originalCategory and
-- originalComment are accepted but not used. Amount, SnapshotDate and Details are
-- stored with every insert/update. The procedure still returns an (empty)
-- conflict result set, so it keeps the usp_SaveAssessments contract.
EXEC(N'CREATE OR ALTER PROCEDURE dbo.usp_SaveDriftOppdragComments
    @BatchId    UNIQUEIDENTIFIER,
    @Report     NVARCHAR(50),
    @SavedBy    NVARCHAR(200),
    @Payload    NVARCHAR(MAX),
    @Status     VARCHAR(20) OUTPUT,
    @Inserted   INT OUTPUT,
    @Updated    INT OUTPUT,
    @Deleted    INT OUTPUT
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    SELECT @Inserted = 0, @Updated = 0, @Deleted = 0;

    CREATE TABLE #conflicts (
        Key1            NVARCHAR(200)   NOT NULL,
        Key2            NVARCHAR(200)   NOT NULL,
        Key3            NVARCHAR(200)   NOT NULL,
        CurrentCategory NVARCHAR(50)    NULL,
        CurrentComment  NVARCHAR(2000)  NULL,
        ModifiedBy      NVARCHAR(200)   NULL,
        ModifiedAt      DATETIME2       NULL
    );

    IF EXISTS (SELECT 1 FROM dbo.DriftOppdragSaveBatch WHERE BatchId = @BatchId)
    BEGIN
        SET @Status = ''duplicate'';
        SELECT * FROM #conflicts;
        RETURN;
    END;

    DECLARE @msg NVARCHAR(2048);
    IF ISJSON(@Payload) = 0 THROW 50400, ''Payload is not valid JSON.'', 1;
    IF NOT EXISTS (SELECT 1 FROM dbo.DriftOppdragReport WHERE Code = @Report)
    BEGIN
        SELECT @msg = CONCAT(N''Unknown report "'', @Report, N''". Kontekst must be one of: '',
                             STRING_AGG(Code, N'', '') WITHIN GROUP (ORDER BY SortOrder))
        FROM dbo.DriftOppdragReport;
        THROW 50400, @msg, 1;
    END;

    SELECT ISNULL(j.Key1, N'''') AS Key1, ISNULL(j.Key2, N'''') AS Key2, ISNULL(j.Key3, N'''') AS Key3,
           CASE WHEN LEN(j.Key1) = 6 AND j.Key1 NOT LIKE N''%[^0-9]%'' THEN CAST(j.Key1 AS INT) END AS MonthKey,
           LTRIM(RTRIM(j.Key2))                          AS CustomerNo,
           j.Amount,
           j.SnapshotDate,
           CASE WHEN ISJSON(j.Details) = 1 AND LEN(j.Details) <= 4000 THEN j.Details END AS Details,
           NULLIF(LTRIM(RTRIM(j.NewCategory)), N'''')      AS NewCategory,
           NULLIF(LTRIM(RTRIM(j.NewComment)), N'''')       AS NewComment,
           NULLIF(LTRIM(RTRIM(j.OriginalCategory)), N'''') AS OriginalCategory,
           NULLIF(LTRIM(RTRIM(j.OriginalComment)), N'''')  AS OriginalComment
    INTO #rows
    FROM OPENJSON(@Payload, ''$.rows'') WITH (
            Key1             NVARCHAR(200)  ''$.keys[0]'',
            Key2             NVARCHAR(200)  ''$.keys[1]'',
            Key3             NVARCHAR(200)  ''$.keys[2]'',
            Amount           DECIMAL(19,4)  ''$.amount'',
            SnapshotDate     DATE           ''$.snapshotDate'',
            Details          NVARCHAR(MAX)  ''$.details'' AS JSON,
            NewCategory      NVARCHAR(50)   ''$.category'',
            NewComment       NVARCHAR(2000) ''$.comment'',
            OriginalCategory NVARCHAR(50)   ''$.originalCategory'',
            OriginalComment  NVARCHAR(2000) ''$.originalComment''
         ) j;

    -- Validate
    IF NOT EXISTS (SELECT 1 FROM #rows) THROW 50400, ''Nothing to save.'', 1;
    IF EXISTS (SELECT 1 FROM #rows WHERE Key3 <> N'''' OR ISNULL(CustomerNo, N'''') = N'''')
        THROW 50400, ''Radnøkkel must be exactly two fields: month (YYYYMM) and customer number.'', 1;
    IF EXISTS (SELECT 1 FROM #rows WHERE LEN(CustomerNo) > 50)
        THROW 50400, ''Customer number is too long (max 50).'', 1;
    SELECT TOP 1 @msg = CONCAT(N''Month must be YYYYMM, e.g. 202611 (got "'', Key1, N''"). Use a month key column, not the month name.'')
    FROM #rows WHERE MonthKey IS NULL OR MonthKey NOT BETWEEN 200001 AND 209912 OR MonthKey % 100 NOT BETWEEN 1 AND 12;
    IF @msg IS NOT NULL THROW 50400, @msg, 1;
    IF EXISTS (SELECT 1 FROM #rows GROUP BY MonthKey, CustomerNo HAVING COUNT(*) > 1)
        THROW 50400, ''Payload contains the same row more than once.'', 1;

    SELECT @msg = LEFT(STRING_AGG(CAST(CONCAT(N''"'', r.NewCategory, N''"'') AS NVARCHAR(MAX)), '', ''), 1000)
    FROM (SELECT DISTINCT NewCategory FROM #rows WHERE NewCategory IS NOT NULL) r
    WHERE NOT EXISTS (SELECT 1 FROM dbo.DriftOppdragCategory c WHERE c.Code = r.NewCategory AND c.IsActive = 1);
    IF @msg IS NOT NULL
    BEGIN
        SET @msg = CONCAT(''Unknown category: '', @msg, ''. Add it to dbo.DriftOppdragCategory.'');
        THROW 50400, @msg, 1;
    END;

    BEGIN TRANSACTION;

    -- Last save wins: no conflict check, anyone may change any row.
    -- The overwritten version is kept in dbo.DriftOppdragCommentHistory.
    -- Lock the rows and key ranges first, so two simultaneous saves of the
    -- same new row wait for each other instead of failing on the primary key.
    DECLARE @locked INT;
    SELECT @locked = COUNT(*)
    FROM #rows s
    JOIN dbo.DriftOppdragComment t WITH (UPDLOCK, HOLDLOCK)
      ON t.Report = @Report AND t.MonthKey = s.MonthKey AND t.CustomerNo = s.CustomerNo;

    UPDATE t SET Category = s.NewCategory, Comment = s.NewComment, Amount = s.Amount, SnapshotDate = s.SnapshotDate, Details = s.Details,
                 ModifiedBy = @SavedBy, BatchId = @BatchId
    FROM dbo.DriftOppdragComment t
    JOIN #rows s ON t.Report = @Report AND t.MonthKey = s.MonthKey AND t.CustomerNo = s.CustomerNo
    WHERE (s.NewCategory IS NOT NULL OR s.NewComment IS NOT NULL)
      AND NOT EXISTS (SELECT t.Category, t.Comment INTERSECT SELECT s.NewCategory, s.NewComment);
    SET @Updated += @@ROWCOUNT;

    INSERT INTO dbo.DriftOppdragComment (Report, MonthKey, CustomerNo, Category, Comment, Amount, SnapshotDate, Details, ModifiedBy, BatchId)
    SELECT @Report, s.MonthKey, s.CustomerNo, s.NewCategory, s.NewComment, s.Amount, s.SnapshotDate, s.Details, @SavedBy, @BatchId
    FROM #rows s
    WHERE (s.NewCategory IS NOT NULL OR s.NewComment IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM dbo.DriftOppdragComment t
                      WHERE t.Report = @Report AND t.MonthKey = s.MonthKey AND t.CustomerNo = s.CustomerNo);
    SET @Inserted += @@ROWCOUNT;

    -- Stamp the deleting user (and the amount they saw) first, so history shows who cleared the row
    UPDATE t SET ModifiedBy = @SavedBy, BatchId = @BatchId, Amount = ISNULL(s.Amount, t.Amount),
                 SnapshotDate = ISNULL(s.SnapshotDate, t.SnapshotDate), Details = ISNULL(s.Details, t.Details)
    FROM dbo.DriftOppdragComment t
    JOIN #rows s ON t.Report = @Report AND t.MonthKey = s.MonthKey AND t.CustomerNo = s.CustomerNo
    WHERE s.NewCategory IS NULL AND s.NewComment IS NULL;

    DELETE t
    FROM dbo.DriftOppdragComment t
    JOIN #rows s ON t.Report = @Report AND t.MonthKey = s.MonthKey AND t.CustomerNo = s.CustomerNo
    WHERE s.NewCategory IS NULL AND s.NewComment IS NULL;
    SET @Deleted += @@ROWCOUNT;

    INSERT INTO dbo.DriftOppdragSaveBatch (BatchId, Report, SavedBy, Inserted, Updated, Deleted, Payload)
    VALUES (@BatchId, @Report, @SavedBy, @Inserted, @Updated, @Deleted, @Payload);

    COMMIT;
    SET @Status = ''saved'';
    SELECT * FROM #conflicts;
END;');

-- ── 6. Views for Power BI ─────────────────────────────────────────────────
-- RowKey = 'MonthKey|CustomerNo', e.g. '202611|100234'. Build the same column
-- in the fact table and relate on it.
EXEC(N'CREATE OR ALTER VIEW dbo.vw_DriftOppdragComment AS
SELECT c.Report, c.MonthKey, c.CustomerNo,
       CONCAT(c.MonthKey, N''|'', c.CustomerNo) AS RowKey,
       c.Category, k.SortOrder AS CategorySort, c.Comment,
       c.Amount AS AmountAtComment, c.SnapshotDate, c.Details AS DetailsAtComment,
       c.ModifiedBy, CAST(c.ValidFrom AT TIME ZONE ''UTC'' AT TIME ZONE ''W. Europe Standard Time'' AS DATETIME2(0)) AS ModifiedAt
FROM dbo.DriftOppdragComment c
LEFT JOIN dbo.DriftOppdragCategory k ON k.Code = c.Category;');

EXEC(N'CREATE OR ALTER VIEW dbo.vw_DriftOppdrag_WIP AS
SELECT MonthKey, CustomerNo, RowKey, Category, CategorySort, Comment, AmountAtComment, SnapshotDate, ModifiedBy, ModifiedAt
FROM dbo.vw_DriftOppdragComment WHERE Report = N''WIP'';');

EXEC(N'CREATE OR ALTER VIEW dbo.vw_DriftOppdrag_Kundefordringer AS
SELECT MonthKey, CustomerNo, RowKey, Category, CategorySort, Comment, AmountAtComment, SnapshotDate, ModifiedBy, ModifiedAt
FROM dbo.vw_DriftOppdragComment WHERE Report = N''Kundefordringer'';');

EXEC(N'CREATE OR ALTER VIEW dbo.vw_DriftOppdrag_OppNedskrivning AS
SELECT MonthKey, CustomerNo, RowKey, Category, CategorySort, Comment, AmountAtComment, SnapshotDate, ModifiedBy, ModifiedAt
FROM dbo.vw_DriftOppdragComment WHERE Report = N''OppNedskrivning'';');

EXEC(N'CREATE OR ALTER VIEW dbo.vw_DriftOppdrag_Risiko AS
SELECT MonthKey, CustomerNo, RowKey, Category, CategorySort, Comment, AmountAtComment, SnapshotDate, ModifiedBy, ModifiedAt
FROM dbo.vw_DriftOppdragComment WHERE Report = N''Risiko'';');

-- Every version, including cleared rows. Reads the current and history tables
-- directly: FOR SYSTEM_TIME leaves out the zero-length version the save
-- procedure writes just before it deletes a row, and that version tells who
-- cleared it. IsRemoval = 1 on that version: the comment was cleared at
-- ValidFrom by ModifiedBy. The last version of a cleared row has ValidTo < 9999-12-31.
EXEC(N'CREATE OR ALTER VIEW dbo.vw_DriftOppdragCommentHistory AS
SELECT c.Report, c.MonthKey, c.CustomerNo,
       CONCAT(c.MonthKey, N''|'', c.CustomerNo) AS RowKey,
       c.Category, c.Comment, c.Amount AS AmountAtComment, c.SnapshotDate, c.Details AS DetailsAtComment,
       c.ModifiedBy, c.BatchId,
       CAST(c.ValidFrom AT TIME ZONE ''UTC'' AT TIME ZONE ''W. Europe Standard Time'' AS DATETIME2(0)) AS ValidFrom,
       CASE WHEN c.ValidTo >= ''9999-12-31'' THEN c.ValidTo ELSE CAST(c.ValidTo AT TIME ZONE ''UTC'' AT TIME ZONE ''W. Europe Standard Time'' AS DATETIME2(0)) END AS ValidTo,
       CAST(CASE WHEN c.ValidFrom = c.ValidTo THEN 1 ELSE 0 END AS BIT) AS IsRemoval
FROM (
    SELECT Report, MonthKey, CustomerNo, Category, Comment, Amount, SnapshotDate, Details, ModifiedBy, BatchId, ValidFrom, ValidTo
    FROM dbo.DriftOppdragComment
    UNION ALL
    SELECT Report, MonthKey, CustomerNo, Category, Comment, Amount, SnapshotDate, Details, ModifiedBy, BatchId, ValidFrom, ValidTo
    FROM dbo.DriftOppdragCommentHistory
) c;');

-- ── Examples ──────────────────────────────────────────────────────────────
-- New category:   INSERT dbo.DriftOppdragCategory (Code, SortOrder) VALUES (N'Ikke relevant', 4);
-- Row history:    SELECT * FROM dbo.vw_DriftOppdragCommentHistory
--                 WHERE Report = N'WIP' AND RowKey = N'202611|100234' ORDER BY ValidFrom;

-- ── 7. Access for the Function App (managed identity) ─────────────────────
GRANT EXECUTE ON dbo.usp_SaveDriftOppdragComments TO [func-powerbiwriteback];

SELECT Code, Name FROM dbo.DriftOppdragReport ORDER BY SortOrder;
