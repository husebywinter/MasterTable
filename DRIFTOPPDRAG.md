# Driftsrapport Oppdrag – kommentarer med beløps-snapshot

Rapporten har fire sider: WIP, Kundefordringer, Opp- og nedskrivninger og Risikoavsetninger. Brukerne kommenterer topp 10 kunder per måned. Kommentarene lagres i en **egen tabell** (`dbo.DriftOppdragComment`), atskilt fra `dbo.Assessment`. Sammen med hver kommentar lagres **beløpet brukeren så** da raden ble lagret.

Samme Function App og samme visual (Vurderingstabell **v1.0.6.0** eller nyere) brukes. Det eneste som skiller dem, er Function URL og Kontekst.

## Tabellen

| Kolonne | Innhold | Eksempel |
|---|---|---|
| `Report` | Rapportside (= Kontekst i visualen) | `WIP` |
| `MonthKey` | Måned som YYYYMM | `202611` |
| `CustomerNo` | Kundenummer | `100234` |
| `Category` | Ikke i bruk for denne rapporten (visualen sender tom) | |
| `Comment` | Fritekst, maks 2000 tegn | `Faktureres i desember` |
| `Amount` | Beløpet da raden sist ble lagret (snapshot) | `1250000.0000` |
| `ModifiedBy`, `ValidFrom` | Hvem og når (fylles automatisk) | |

Primærnøkkel: `Report + MonthKey + CustomerNo`. Tabellen er temporal: alle tidligere versjoner, med beløpet slik det var den gangen, ligger i `dbo.DriftOppdragCommentHistory`.

Gyldige rapportkoder (Kontekst): `WIP`, `Kundefordringer`, `OppNedskrivning`, `Risiko`.

## Steg

- [ ] **1. Lag tabellene**
  Azure-portalen › SQL-databasen `sqldb-powerbiwriteback` › **Query editor** › lim inn hele [`database/driftoppdrag_portal.sql`](database/driftoppdrag_portal.sql) › **Run**.
  Til slutt skal du se de fire rapportkodene. Skriptet gir også funksjonen tilgang (`GRANT EXECUTE … TO [func-powerbiwriteback]`).

- [ ] **2. Deploy den nye funksjonspakken**
  Samme fremgangsmåte som før (OPPSETT.md, Del B steg 7): last ned [`AssessmentVisual/dist/MasterTable-function.zip`](AssessmentVisual/dist/MasterTable-function.zip), gi den navnet `released-package.zip`, last opp i containeren (overskriv) og **Restart**.
  Under **Overview › Functions** skal du nå se **saveDriftOppdrag** i tillegg til saveAssessment. Den gamle tabellen fungerer som før.

- [ ] **3. Importer den nye visualen**
  [`AssessmentVisual/dist/…1.0.6.0.pbiviz`](AssessmentVisual/dist/). I Power BI Desktop: **…** under Visualiseringer › *Import a visual from a file*. Den erstatter den gamle versjonen i rapporter der den allerede er brukt.

- [ ] **4. Datamodellen**
  - **Datotabellen** må ha en månedsnøkkel som heltall YYYYMM (f.eks. `MonthKey = YEAR([Date]) * 100 + MONTH([Date])`). Bruk *ikke* `MonthAndYearName` som nøkkel: navnet avhenger av språk, og lagringen avvises.
  - **Hent views** med lagringsmodus **DirectQuery** (ikke Import): `vw_DriftOppdrag_WIP`, `vw_DriftOppdrag_Kundefordringer`, `vw_DriftOppdrag_OppNedskrivning`, `vw_DriftOppdrag_Risiko`. Faktatabellene kan fortsatt være Import. Se «Hvorfor vises ikke lagrede kommentarer etter oppdatering?» under.
  - **Relasjon:** viewene har `RowKey` = `202611|100234`. Lag samme kolonne i faktatabellen, f.eks. i Power Query: `Text.From([MonthKey]) & "|" & Text.From([Kundenummer])`. Koble view → fakta på `RowKey` (én-til-mange, enkel retning fra viewet).

- [ ] **5. Mål per side** (eksempel for WIP)
  ```DAX
  WIP Kommentar       = MAX ( vw_DriftOppdrag_WIP[Comment] )
  Bruker              = USERPRINCIPALNAME ()
  ```

- [ ] **6. Visualen på hver side**

  | Felt i visualen | Innhold |
  |---|---|
  | Radnøkkel | `MonthKey`, så `Kundenummer` (nøyaktig to, i denne rekkefølgen) |
  | Infokolonner | `MonthAndYearName`, `Kundenavn` |
  | Verdier | `[WIP]` |
  | Kommentar (lagret) | `[WIP Kommentar]` |
  | **Snapshot-beløp** | `[WIP]` – beløpet som lagres sammen med kommentaren |
  | Bruker | `[Bruker]` |

  **Format › Write-back**
  - Function URL: `https://func-powerbiwriteback-cjgbb5gbfkh4gzad.swedencentral-01.azurewebsites.net/api/driftoppdrag/save`
  - Function key: samme `default`-nøkkel som før
  - Kontekst: `WIP` (de andre sidene: `Kundefordringer`, `OppNedskrivning`, `Risiko`)

  **Format › Tabell › Vis kategori:** Av. Da vises bare kommentarfeltet, og feltet *Kategori (lagret)* trengs ikke.

  **Topp 10:** Filtre på visualen › `Kundenavn` › *Top N* › 10 etter `[WIP]`. Velg måned med en slicer på `MonthAndYearName`.

- [ ] **7. Test**
  Klikk puls-knappen i visualen, skriv passordet `admin` og trykk *Start test* (alle steg grønne), skriv en kommentar og lagre. Sjekk i Query editor:
  ```sql
  SELECT * FROM dbo.vw_DriftOppdragComment ORDER BY ModifiedAt DESC;
  ```

## Hvordan snapshot fungerer

- Beløpet lagres hver gang raden lagres med en endring i kategori eller kommentar. Endres bare tallet i kilden, står det gamle snapshot-beløpet til noen lagrer raden på nytt. Snapshot-beløpet vises ikke i rapporten, men ligger i `AmountAtComment` i viewene og historikken (for revisjon).
- Tømmes både kategori og kommentar, slettes raden. Siste versjon, med beløp og hvem som tømte den, ligger i historikken.
- Faller en kunde ut av topp 10 neste måned, ligger kommentaren trygt på sin måned.
- Brukes ikke feltet *Snapshot-beløp*, lagres `Amount` som tom.

Historikk for én rad:
```sql
SELECT * FROM dbo.vw_DriftOppdragCommentHistory
WHERE Report = N'WIP' AND RowKey = N'202611|100234' ORDER BY ValidFrom;
```

## Oppdatering av data etter lagring

Visualen lagrer rett i databasen, men det den *viser*, kommer fra datamodellen i Power BI. Power BI husker svarene på spørringer den allerede har gjort, så samme spørring gir det gamle svaret. Det vanlige kallet for «hent data på nytt» fra en visual (`refreshHostData`) er sperret av Microsoft for visualer som ikke er godkjent av dem.

Derfor bruker visualen et triks: den legger et filter på seg selv som alltid er sant, men litt forskjellig hver gang (for eksempel «Kundenummer inneholder ikke `r7`»). Da blir spørringen ny, og Power BI må spørre databasen. Bare denne visualen påvirkes; alle rader vises som før.

- Trikset kjøres **automatisk etter lagring**, og når du klikker **oppdater-knappen** (pila) i verktøylinjen.
- Etter knappen står det «Oppdatert hh:mm». Kom det ikke data innen 10 sekunder, står det «Fikk ikke hentet nye data automatisk. Trykk Oppdater (Refresh) i Power BI».
- Det du nettopp lagret, vises uansett, også om dataene ikke er hentet ennå.
- Viewene må være **DirectQuery**: Modellvisning › velg `vw_DriftOppdrag_…` › Egenskaper › Avansert › Lagringsmodus. Med Import har Power BI bare en kopi og kan ikke hente ferskt før datasettet oppdateres. I Power BI Service krever DirectQuery gatewayen fra OPPSETT.md, Del C.
- Andre visualer på siden (summer, kort) oppdateres ikke av trikset. Trengs det, bruk automatisk sideoppdatering (Format › Sideoppdatering › Endringsregistrering på `MAX ( vw_DriftOppdragComment[ModifiedAt] )`). I Service krever korte intervaller Premium-/Fabric-kapasitet.

Trikset er laget uten å kunne testes i ekte Power BI. Sier visualen «Fikk ikke hentet nye data automatisk» i Desktop med DirectQuery, gi beskjed.

## Tilkoblingstest

Puls-knappen (lengst til høyre i verktøylinjen) åpner tilkoblingstesten. Passord: `admin`. Passordet skjuler bare testen for vanlige brukere; det står i visualens kode og er ingen sikkerhetssperre. Feiler en lagring, ser brukeren bare feilmeldingen og beskjed om at rapporteier kan kjøre testen.

## Testdata

[`AssessmentVisual/dist/Dummydata_DriftOppdrag.csv`](AssessmentVisual/dist/Dummydata_DriftOppdrag.csv): 15 kunder × 3 måneder med `MonthKey`, `MonthAndYearName`, `Kundenummer`, `Kundenavn` og beløp for alle fire områdene.

## Feilmeldinger

| Melding | Årsak |
|---|---|
| `Unknown report "…"` | Kontekst er ikke en av `WIP`, `Kundefordringer`, `OppNedskrivning`, `Risiko`. |
| `Month must be YYYYMM` | Første radnøkkel er ikke en månedsnøkkel (f.eks. `MonthAndYearName` brukt som nøkkel). |
| `Radnøkkel must be exactly 2 fields` | Radnøkkel skal ha nøyaktig måned og kundenummer. |
| `Fant ikke funksjonen (HTTP 404)` | Den nye funksjonspakken er ikke deployet, eller URL-en slutter ikke på `/api/driftoppdrag/save`. |
| `Database error` | Se loggen i Function App-en. Mangler `GRANT EXECUTE`, kjør steg 1 på nytt. |
