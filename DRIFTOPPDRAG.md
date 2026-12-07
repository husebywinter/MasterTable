# Driftsrapport Oppdrag – kommentarer med beløps-snapshot

Rapporten har fire sider: WIP, Kundefordringer, Opp- og nedskrivninger og Risikoavsetninger. Brukerne kommenterer topp 10 kunder per måned. Kommentarene lagres i en **egen tabell** (`dbo.DriftOppdragComment`), atskilt fra `dbo.Assessment`. Sammen med hver kommentar lagres **beløpet brukeren så** da raden ble lagret.

Samme Function App og samme visual (Vurderingstabell **v1.45.3.0** eller nyere) brukes. Det eneste som skiller dem, er Function URL og Kontekst. Visualen er på engelsk fra v1.5 (knapper, meldinger, feltnavn og Format-panelet: Table, Toolbar, History, Write-back › Context).

## Tabellen

| Kolonne | Innhold | Eksempel |
|---|---|---|
| `Report` | Rapportside (= Kontekst i visualen) | `WIP` |
| `MonthKey` | Måned som YYYYMM | `202611` |
| `CustomerNo` | Kundenummer | `100234` |
| `Category` | Ikke i bruk for denne rapporten (visualen sender tom) | |
| `Comment` | Fritekst, maks 2000 tegn | `Faktureres i desember` |
| `Amount` | Beløpet da raden sist ble lagret (snapshot) | `1250000.0000` |
| `SnapshotDate` | Statusdatoen beløpet gjelder (fra `[MaxDate]` via feltet *Statusdato*) | `2026-11-30` |
| `ModifiedBy`, `ValidFrom` | Hvem og når (fylles automatisk). Tabellen lagrer UTC; viewene viser norsk tid (`ModifiedAt`, `ValidFrom`, `ValidTo`) | |

Primærnøkkel: `Report + MonthKey + CustomerNo`. Tabellen er temporal: alle tidligere versjoner, med beløpet slik det var den gangen, ligger i `dbo.DriftOppdragCommentHistory`.

Gyldige rapportkoder (Kontekst): `WIP`, `Kundefordringer`, `OppNedskrivning`, `Risiko`.

## Steg

- [ ] **1. Lag tabellene**
  Azure-portalen › SQL-databasen `sqldb-powerbiwriteback` › **Query editor** › lim inn hele [`database/driftoppdrag_portal.sql`](database/driftoppdrag_portal.sql) › **Run**.
  Til slutt skal du se de fire rapportkodene. Skriptet gir også funksjonen tilgang (`GRANT EXECUTE … TO [func-powerbiwriteback]`).
  Skriptet kan kjøres på nytt over en eksisterende database: data beholdes, kolonnen `SnapshotDate` legges til, og prosedyren og viewene oppdateres (med norsk tid i `ModifiedAt`).

- [ ] **2. Deploy den nye funksjonspakken**
  Samme fremgangsmåte som før (OPPSETT.md, Del B steg 7): last ned [`AssessmentVisual/dist/MasterTable-function.zip`](AssessmentVisual/dist/MasterTable-function.zip), gi den navnet `released-package.zip`, last opp i containeren (overskriv) og **Restart**.
  Under **Overview › Functions** skal du nå se **saveDriftOppdrag** i tillegg til saveAssessment. Den gamle tabellen fungerer som før.

- [ ] **3. Importer den nye visualen**
  [`AssessmentVisual/dist/…1.45.3.0.pbiviz`](AssessmentVisual/dist/). I Power BI Desktop: **…** under Visualiseringer › *Import a visual from a file*. Den erstatter den gamle versjonen i rapporter der den allerede er brukt.

- [ ] **4. Datamodellen**
  - **Hent viewet** `vw_DriftOppdragComment` (ett view for alle fire rapportene) med lagringsmodus **DirectQuery**. Faktatabellene kan fortsatt være Import. Du trenger **ingen relasjon** mellom viewet og resten av modellen; målene under kobler selv.
  - `CustomerNo` er tekst i databasen. Er `BillToCustomerNumber` et tall i modellen, endre typen på `CustomerNo` i Power Query (Endre type › Heltall), så de matcher.
  - **Sidefilter** på hver side: `vw_DriftOppdragComment[Report]` = `WIP` (henholdsvis `Kundefordringer`, `OppNedskrivning`, `Risiko`). Da kan alle sidene bruke de samme målene.

- [ ] **5. Tre mål (felles for alle sidene)**
  Alle målene ligger også i [`AssessmentVisual/dist/DriftOppdrag_DAX.txt`](AssessmentVisual/dist/DriftOppdrag_DAX.txt), klare til å kopiere.
  Kundenøkkelen er `common_dim_billto_customer[BillToCustomerNumber]`. Bytt `[MaxDate]` med målet for Status per dato.
  ```DAX
  Statusdato =
  CALCULATE ( [MaxDate], ALLSELECTED () )

  Kommentar =
  VAR m = YEAR ( [Statusdato] ) * 100 + MONTH ( [Statusdato] )
  RETURN
      CALCULATE (
          MAX ( vw_DriftOppdragComment[Comment] ),
          vw_DriftOppdragComment[MonthKey] = m,
          TREATAS ( VALUES ( common_dim_billto_customer[BillToCustomerNumber] ), vw_DriftOppdragComment[CustomerNo] )
      )

  Forrige kommentar =
  VAR m = YEAR ( [Statusdato] ) * 100 + MONTH ( [Statusdato] )
  VAR kunde = TREATAS ( VALUES ( common_dim_billto_customer[BillToCustomerNumber] ), vw_DriftOppdragComment[CustomerNo] )
  VAR siste =
      CALCULATE ( MAX ( vw_DriftOppdragComment[MonthKey] ), vw_DriftOppdragComment[MonthKey] < m, kunde )
  VAR tekst =
      CALCULATE ( MAX ( vw_DriftOppdragComment[Comment] ), vw_DriftOppdragComment[MonthKey] = siste, kunde )
  RETURN IF ( NOT ISBLANK ( tekst ), siste & "|" & tekst )

  Bruker = USERPRINCIPALNAME ()
  ```
  `ALLSELECTED ()` i `Statusdato` gjør at alle rader får samme dato. Uten den blir `[MaxDate]` siste dato per kunde, og måneden kan bli feil.

  Vil du vise når og av hvem kommentaren ble endret, ligger målene `Endret` og `Endret av` i DAX-fila. Legg dem i *Verdier*. Kolonnene `ModifiedAt`/`ModifiedBy` fra viewet kan ikke brukes direkte, for da blir det samme verdi på alle rader. Visualen viser tidspunktet som «01.12.2026 06:45».

  `Forrige kommentar` sender måneden foran teksten (`202610|Venter på …`). Visualen viser det som «Okt: Venter på …» og tar bare med teksten når brukeren klikker *Bruk*.

- [ ] **6. Visualen på hver side**

  | Felt i visualen | Innhold |
  |---|---|
  | Row key | `common_dim_billto_customer[BillToCustomerNumber]` (bare kunden – måneden kommer fra statusdatoen) |
  | Info columns | `Kundenavn` |
  | **Value group 1 (snapshot)** | `[WIP]` (Total WIP) først, så delene (alderskategoriene, Gross WIP, Net On Account). Det er disse verdiene som lagres sammen med kommentaren. |
  | Value group 2 / 3 | andre utvalg av tallene (valgfritt), f.eks. bare 61-90, 91+ og Net On Account. Vises bare, lagres ikke. |
  | Comment (saved) | `[Kommentar]` |
  | After comment | `[Endret]`, `[Endret av]` (valgfritt) |
  | **Status date** | `[Statusdato]` |
  | History | `[Historikk]` (valgfritt, se under) |
  | Revisions | `[Revisjoner]` / Revision (valgfritt; med *Format › History › Comment history settings (⚙)*) |
  | Daily values | `[Dagsverdier]` (valgfritt, for Compare) |
  | User | `[Bruker]` |

  **Format › Value groups (v1.45):** *Number of groups* (1–3, standard 3; grupper uten mål tas ikke med), og for hver gruppe *Group N name* (teksten på knappen) og *Group N position* (rekkefølgen på knappene; 1 er valgt fra start). Knappene står øverst til høyre; med én gruppe vises ingen knapper. Tabellen viser tallene i gruppen som er valgt, i rekkefølgen i feltet. Ved lagring tas bare verdiene i **Value group 1 (snapshot)** med, uansett hvilken gruppe som vises: første mål blir beløpet (`AmountAtComment`), resten detaljene (`DetailsAtComment`) i historikken og Compare. *Daily values* må ha tallene i rekkefølgen alderskategoriene (yngst først), Gross, øvrige og Net On Account.

  **Format › Write-back**
  - Function URL: `https://func-powerbiwriteback-cjgbb5gbfkh4gzad.swedencentral-01.azurewebsites.net/api/driftoppdrag/save`
  - Function key: samme `default`-nøkkel som før
  - Kontekst: `WIP` (de andre sidene: `Kundefordringer`, `OppNedskrivning`, `Risiko`)

  **Format › Table › Show category:** Av (standard fra v1.45). Ratejustering slår den på.

  **Format › Table › Sort by:** velg verdikolonnen (f.eks. `WIP`) og **Sort order** *Highest to lowest* (standard) eller *Lowest to highest*. Tabellen åpner sortert slik; brukeren kan klikke på en overskrift for å sortere annerledes (tall: høyest først ved første klikk). Tomme verdier havner alltid nederst.

  **Format › Toolbar:** slå av det som ikke skal vises: Lagre, Forkast, Eksporter til Excel, Hent oppdaterte data, Innstillinger (puls-knappen), Søkefelt, Bare endrede og Statusdato («Status per …»). Som standard vises **Lagre**, **Forkast** (X), **Hent oppdaterte data** (fra v1.45.1) og statusdatoen; resten slår du på her. Lagring sperres fortsatt hvis statusdatoen mangler, også når teksten er skjult. Ctrl+S lagrer også når Lagre-knappen er skjult. Skjules puls-knappen, slår rapporteier den på igjen her for å kjøre tilkoblingstesten.

  **Kolonner (v1.8):**
  - *Format › Table › Show row key columns* av skjuler kundenummeret; det brukes fortsatt som radnøkkel ved lagring.
  - Lange overskrifter brytes over to linjer.
  - **Kommentarfeltet** (v1.12.3): **Alt+Enter** gir ny linje (Enter går fortsatt til neste rad), og feltet blir høyere med to, tre … linjer. Lange kommentarer brytes også over flere linjer.
  - **After comment**: kolonner som skal stå til høyre for kommentaren, f.eks. `[Endret]` (Submitted) og `[Endret av]` (Author). Overskriften er navnet på målet eller feltet.
  - Excel-eksporten tar med alle kolonnene i samme rekkefølge (også skjulte nøkkel- og detaljkolonner).

  **Format › History** (på som standard): legg målet `[Historikk]` fra [`DriftOppdrag_DAX.txt`](AssessmentVisual/dist/DriftOppdrag_DAX.txt) i feltet **History**. Under tabellen står «Click a customer to see the comment history» (historikken er på engelsk). Når brukeren klikker på en kunde, vises kundens kommentarer som en tidslinje fra eldst til nyest. Hvert punkt viser «Nov 26 · 30.11» (måneden kommentaren gjelder og rapportdatoen den ble skrevet mot, `SnapshotDate`), «Submitted 01.12.2026 10:19», hvem som lagret, og under det beløpet (med endring fra måneden før), kategori og kommentaren. Den nyeste er merket «Last» ved måneden. Det er det som står i `DriftOppdragComment` nå, én kommentar per måned for alle måneder (datofilteret begrenser ikke historikken), ikke alle tidligere versjoner (de ligger i `vw_DriftOppdragCommentHistory`). Klikk på raden igjen eller ✕ for å lukke. Uten feltet Historikk vises ingenting; slå av under Format › History om historikken ikke skal brukes. *Amount label* (standard: navnet på første mål i Value group 1 (snapshot)), *Number of months* (standard 36) og *Recent months in detail* (standard 6) kan endres. Eldre måneder samles i kvartaler til venstre («Q1 26 ▸ · 2 comments»); klikk for å åpne eller lukke. Et kvartal deles aldri: faller grensen midt i et, vises hele kvartalet som enkeltmåneder. Ingen endring i database eller funksjon.

  **Revisjoner** (valgfritt; fra v1.45.3 må tannhjulet også slås på under *Format › History › Comment history settings (⚙)*, av som standard): kjør [`DriftOppdrag_Revisjoner_SQL.txt`](AssessmentVisual/dist/DriftOppdrag_Revisjoner_SQL.txt) (oppdaterer `vw_DriftOppdragCommentHistory`, ingen data endres), hent viewet inn med DirectQuery uten relasjon, og legg målet `[Revisjoner]` i feltet **Revisions**. Tannhjulet (⚙) nederst til venstre i 14-månederslisten (▴) ber først om en kode («mc»; en sperre mot uønskede klikk, ikke tilgangskontroll) og har så ett valg, av som standard (v1.16):
  - **Show comment history**: hver måned med tidligere versjoner får «2 earlier versions ▸» under kommentaren; klikk folder dem ut under måneden (når, kommentar, hvem, *Replaced*/*Removed*; tall og aldersfordeling fra rapporten). Tømte kommentarer vises også («Comment removed»), både i listen og i tidslinjen.

  Tidslinjen starter alltid helt til høyre (nyeste). Er det flere måneder enn det er plass til, blar **‹ ›** i hjørnet bakover og fremover.

  **Kortene (v1.11):** hver måned viser «Dec 2026» (nyeste merket «Latest»), «Total WIP 31.12», beløpet med endringen fra måneden før på samme linje (prosent vises når musepekeren holdes over endringen, v1.12.3) (valuta etter beløpet kan settes i *Format › History › Currency*, tom som standard), aldersstolpen for måneden og for måneden før (dempet) til sammenligning, kategori, kommentaren (to linjer; hele teksten når musepekeren holdes over) og «torw · submitted 2 Dec, 12:34». **ÅrMåned-slicer på siden:** slicer filtrerer også visualen, og da får historikken bare tall for valgt måned. Bruk den frakoblede tabellen `Periode` og (måned)-målene i punkt 4c i [`DriftOppdrag_DAX.txt`](AssessmentVisual/dist/DriftOppdrag_DAX.txt): Period = `Periode[ÅrMåned]`, slicer på `Dato[ÅrMåned]` står som før og bestemmer valgt måned. **Verdiene (v1.13):** med feltet Period viser historikken for alle måneder Total WIP og aldersfordelingen fra målene i rapporten, også for måneder med kommentar (ikke snapshotet som ble lagret med kommentaren). Snapshotet brukes bare for en måned rapporten ikke har tall for (f.eks. eldre kvartaler utenfor datofilteret). **v1.18:** Comment history er åpen når visualet åpnes, på første rad (høyest verdi); ✕ lukker den. I en egen boks til venstre for Comment history (v1.19) står *Compare* (samme linjer som månedskortene): Total WIP og aldersfordelingen på to datoer man velger (klikk på datoene), som standard siste dag i de to månedene før Latest; rapporten har ett tall per måned, så en dato gir tallene for sin måned. ✕ fjerner kortet, *+ Compare* henter det tilbake. **v1.20.2:** Compare er som standard i går mot i dag. Datoene velges i en liten kalender (klikk på datoen; *Today* nederst), bare fra første dag i de rullerende 14 månedene til i dag; samme dag to ganger er lov. Kortet har ▴ på første linje (på høyde med ▴ ved Latest) og ingen kommentarlinje. I søylediagrammet står Total WIP over søylen, og under søylene står datoene. **Dagstall og tabell (v1.20):** med det valgfrie feltet *Daily values* (målet [Dagsverdier], punkt 4d i DAX-filen) gir en dato tallene for dagen, eller nærmeste dag før med tall (inntil 10 dager, f.eks. over en helg; holdt musepekeren over datoen viser hvilken dag tallene er fra). Uten feltet gir en dato tallene for hele måneden. *Compare dates* har også en tabell med tallene (v1.20.1: bortover som i tabellen): én rad per dato (nyeste øverst), kolonnene Total WIP og Detail values, endringen fra datoen før under hvert tall og en *Change*-rad fra første til siste dato når det er flere enn to. **v1.20.3:** tabellen starter under kolonnen Age split, på linje med aldersstolpene over. Kolonnen *Date* heter nå *Reporting Date* (i tabellen, i Compare dates og i Compare-tabellen), og en endring på 0 vises som «0» uten fortegn (v1.21). **▴ ved Compare (v1.19)** åpner *Compare dates* over hele visualet: én rad per dato (datofelt, Total WIP, endring fra datoen før, aldersfordeling, ✕ fjerner datoen), *+ Add date* legger til siste dag i måneden før den eldste, og et søylediagram nederst. Kortet viser de to nyeste datoene (+N når det er flere). ▾ eller Esc går tilbake. Versjonsradene i 14-månederslisten viser datoen versjonen gjelder (statusdatoen, ellers siste dag i måneden) under Month, og hvem og når den ble sendt inn (med klokkeslett) til høyre ved *Replaced*/*Removed*. **Alle måneder for én kunde (v1.17):** med feltet Period har hver kunde en ▾ foran kundenummeret. Den viser bare den kunden, med én rad per måned (nyeste øverst): de rullerende 14 månedene og måneder etter valgt måned frem til i dag (f.eks. Dec 26 uten tall ennå). Kolonnene er de samme, pluss *Month* og *Date* rett etter kundenavnet. Kommentar og kategori lagres på måneden i raden, med rapportens tall for den måneden. *Date* (med Statusdato i feltene, v1.17.1: til høyre for Month og ikke valgbar; hovedvisningen har også Month og Date, for måneden tabellen viser og statusdatoen) er siste dag i måneden, eller dagens dato for inneværende måned, og lagres som statusdato sammen med kommentaren. ▴ på første rad går tilbake til alle kundene. ▾ åpner også Comment history for kunden (v1.17.2). **v1.17.3:** måneden før de 14 (f.eks. Oct 25 når Dec 26 er valgt) leses, men vises ikke; den gir den eldste måneden endringen og den dempede «måneden før»-stolpen i Comment history. Lange kundenavn kortes av med «…» (hele navnet når musepekeren holdes over). **v1.16.2:** versjonsradene viser ikke beløp. DAX 4c: `VAR fra` regnes uten DATE (sikker også når valgt måned er januar–april). **v1.16.1:** tidslinjen under tabellen viser aldri historikken (heller ikke tømte kommentarer), bare 14-månederslisten gjør det. Versjonsradene har ingen aldersstolpe. En tømt måned viser fortsatt tallene fra rapporten. **v1.45.3:** månedsvelgeren øverst til høyre er av som standard (*Format › Toolbar › Month picker*); uten den viser tabellen nyeste måned med tall. Feltet *Revisions* og tannhjulet (koden «mc») er tilbake; tannhjulet slås på under *Format › History › Comment history settings (⚙)*. **v1.45.2:** kolonneoverskriftene vises i sin helhet (lange navn som «Invoiced Unpaid Incl. VAT Due 31-60 Days» brytes over flere linjer i stedet for å kuttes etter tre), og hele navnet står også i hover-teksten. **v1.45.1:** *Number of groups* er 3 som standard, så knappene vises så snart Value group 2 har mål. *Get updated data* er på som standard. Innstillinger som allerede er lagret i rapporten (f.eks. *Number of groups* = 1 eller *Show category* på), beholdes og må endres i Format-panelet. **v1.45:** *Values* og *Detail values* er erstattet av *Value group 1-3* (se Format › Value groups). Bare *Value group 1 (snapshot)* lagres: første mål er beløpet, resten detaljene (feltet *Snapshot amount* er fjernet). Feltene *Previous comment* og *Revisions* er fjernet (*Revisions* kom tilbake i v1.45.3), og *Show category* er av som standard. Knappen *Comment history* er erstattet av ▴ nederst i visualet. Den trekker opp Compare og Comment history som før og forsvinner mens de vises; ✕ på Comment history legger dem bort, og ▴ kommer tilbake. Rapporter fra før v1.45 må legge målene inn i value-gruppene på nytt. **DAX (Dagsverdier, 4d):** dagene hentes fra `Query1[SnapshotDate]`, og målene regnes med `SnapshotDate` = dagen (`[Total WIP 2]` for beløpet), så dagstallene ikke avhenger av relasjonen til `common_dim_date`. **v1.44.2:** et kundefilter fra v1.44 som er lagret i rapporten, fjernes når visualen åpnes (det kunne la hovedtabellen vise bare én kunde). **v1.44.1:** filtrene for Compare sendes bare når feltet *Daily values* er i bruk. `CompareKunde` og `CompareDato` må ikke ha relasjoner (ellers viser hovedtabellen bare kunden i Compare); kolonnen heter derfor `CmpKunde`. **v1.44:** dagstallene regnes bare for kunden som vises i Compare: med *Format › History › Compare customer column* (f.eks. `CompareKunde[CmpKunde]`, frakoblet tabell uten relasjon, punkt 4d) filtrerer visualen også kunden, og [Dagsverdier] regner bare den (ikke alle kundene i modellen). Et klikk på en annen kunde henter dataene på nytt. **v1.43:** Compare dates kan hente dagstall bare for de valgte datoene: med *Format › History › Compare date column* (f.eks. `CompareDato[DatoNr]`, en frakoblet tabell, punkt 4d i DAX-filen) filtrerer visualen den kolonnen til datoene i Compare, og [Dagsverdier] regner bare de dagene (uten valgte datoer: ingenting). Når datoene endres, henter Power BI dataene på nytt; til dagstallene er kommet, viser Compare månedstallene. Uten innstillingen er alt som før. **v1.42:** er kommentaren fjernet (*Removed* som siste handling), viser månedslinja «No comment submitted», og *Removed* står øverst i loggen under. **v1.41:** i versjonsloggen står siste handling (f.eks. *Edited* med teksten som gjelder nå) på samme linje som måneden, ikke en tom rad øverst; eldre handlinger står under. **v1.40:** i versjonsloggen viser en *Edited*-rad teksten før endringen overstreket og dempet over den nye teksten. Øverste rad har ikke lenger «Now» under When. **v1.39:** Compare dates sammenligner som standard siste dag i de to siste månedene (f.eks. 31.10 og 30.11 i desember), også etter *Clear*. Tabellen (Visual 2) har Reporting Date, Total WIP og Change først, like brede som i Visual 1, og deretter alderskategoriene, Gross WIP og Net On Account. Reporting Date er fet i begge. **v1.38:** Compare dates er lagt opp som Comment history: tabellen (Visual 2) og søylediagrammet (Visual 3) starter helt til venstre, tabellen går over hele bredden, og Reporting Date er like bred som i Visual 1, så datoene står rett under hverandre. **v1.37.2:** mer luft mellom tidslinjen og *Clear*. **v1.37.1:** datoene på tidslinjen står annenhver over og under linjen (månedsnavnene nederst), og *Clear* helt til høyre på linjen fjerner datoene (tilbake til standarddatoene). **v1.37:** i Compare dates velges datoene på en tidslinje over de tre visualene (de rullerende 14 månedene frem til i dag). Hver dato er en prikk: dra den for å flytte datoen (piltastene flytter én dag, Shift+pil én måned), klikk på linjen for å legge til en dato, dobbeltklikk (eller Delete) fjerner den (minst to datoer). Visual 1 viser datoen som tekst; datofeltene, ✕ og *+ Add date* er borte. Kortet på hovedsiden har fortsatt datovelgeren. **v1.36:** avhukningene Categories, Table og History i Comment history og Compare dates er knapper som heter *Visual 1* (radene med aldersfordelingen), *Visual 2* (tabellen) og *Visual 3* (søylediagrammet), alle på som standard; et klikk skjuler eller viser delen. **v1.35:** versjonene til en måned vises som en logg med én rad per handling, nyeste øverst: kolonnene Month, When, Action (*Submitted*, *Edited* eller *Removed*), Comment (teksten etter handlingen, overstreket når den ble fjernet; maks 240 px) og By. Øverste rad (*Now*) viser kommentaren som gjelder nå. Månedsvelgeren øverst til høyre er en knapp med egen liste som åpnes rett under den (den innebygde listen åpnet seg langt unna i Power BI). Compare-kortet viser ikke lenger «+N» når flere datoer sammenlignes (▴ viser alle). **v1.34.1:** i Compare dates ligger streken under den tomme overskriften over ✕ på linje med de andre overskriftene. **v1.34:** en måned uten kommentar (også en tømt) har ingenting i *Submitted by*. Fargeforklaringen for aldersfordelingen er fjernet fra Comment history og Compare dates. Pila, tittelen, avhukningene *Categories*, *Table*, *History* og tannhjulet står på samme linje. I versjonene til en måned vises ikke avhukningene og tannhjulet. Tabellen i Comment history har også lenken «N earlier versions ▸» i Comment-kolonnen. Tabellene i Comment history og Compare dates har samme rekkefølge som hovedtabellen: alderskategoriene, Gross WIP, andre verdier, Net On Account og Total WIP til slutt. **v1.33:** ▴ tilbake fra én kunde slår *Comment history*-knappen på igjen hvis den var på før ▾. I Compare dates tar Reporting Date, Total WIP og Change bare den plassen de trenger; tabellen og søylediagrammet starter der Age split begynner, og med få datoer starter første stolpe helt til venstre. **v1.32:** Compare dates er som i v1.30 igjen (tabellen og søylediagrammet starter under Age split), men med få datoer står stolpene nær venstre kant (maks 150 px per stolpe). ▾ på en kunde slår av *Comment history*-knappen. En tømt måned viser «No comment submitted» (ikke «Comment removed»), og alle tekstene den hadde er tidligere versjoner. I versjonene til en måned vises bare Month, Comment, Submitted by og Changed by (ikke Total WIP, Change og Age split), og «Hide earlier versions» er fjernet (tilbake med ← eller Esc). Hover-boksen viser måneden og datoen under («Oct 26» / «31.10.26»), både i Comment history og Compare dates. **v1.31:** i Compare dates er kolonnene Reporting Date, Total WIP og Change smalere, og tabellen og søylediagrammet starter helt til venstre. **v1.30:** Comment history og månedene for én kunde (▾) viser ingen måneder etter måneden som er valgt øverst til høyre (f.eks. ikke Dec 26 når Nov 26 er valgt). Hovedtabellen er smalere: mindre luft i cellene, smalere tallkolonner, kommentarfeltet minst 160 px og kundenavnet maks 190 px (dra i kanten av overskriften for mer). I Compare dates starter søylediagrammet der Age split og tabellen starter. I Comment history og Compare dates skiller en stiplet linje listen, tabellen og søylediagrammet. **v1.29:** *All* står først og er standard, *Selected* som nummer to. Knappen *Comment history* (av som standard) ved siden av viser Compare og Comment history under tabellen, for kunden man har trykket på (ellers første rad). Månedslisten viser bare måneder med tall (f.eks. ikke Dec 26 før den har verdier), og standard er nyeste måned med tall. Alle kolonneoverskriftene står fast når man scroller i tabellen. I Comment history står hvem og når i egen kolonne *Submitted by*, både i listen og i tabellen. Tilbake-pila er kvadratisk og står over tittelen, avhukningene og tannhjulet helt til høyre, og fargeforklaringen på linjen under. I Compare dates står søylediagrammet nederst igjen, og tabellen starter alltid der Age split begynner. **v1.28:** Compare og Comment history vises ikke før man trykker på en kunde (ikke lenger åpne på første rad fra start, og ingen «Click a customer»-boks). Radene i Comment history og tabellene er lavere (én linje per måned når kommentaren er kort; hvem og når står på samme linje som kommentaren), så mer får plass på én side. I Compare dates står søylediagrammet til høyre for radene og tabellen når det er plass til begge; ellers under dem. **v1.27:** i Comment history og Compare dates er tilbake-knappen en pil (←) helt til venstre i overskriften: den går tilbake til tabellen, eller fra versjonene til en måned tilbake til alle månedene (Esc gjør det samme). «‹ All months» er fjernet. Fargeforklaringen og avhukningene står til høyre, og tannhjulet for kommentarhistorikken står helt til høyre i overskriften (ikke lenger nede til venstre). **v1.26:** når musepekeren holdes over en aldersstolpe (kortene, 14-månederslisten, Compare dates og søylediagrammet), viser boksen tre kolonner: måneden (eller datoen), måneden før og endringen. Tabellen i Comment history har samme kolonnebredder som listen over (Month og Total WIP like brede, Comment på linje med Comment), har kolonnen Comment til slutt og vises ikke i versjonene til en måned. **v1.25:** kundenavnet er smalt igjen (som før v1.24), men kundekolonnene kan dras bredere i høyre kant av overskriften (f.eks. for et skjermbilde; dobbeltklikk gir vanlig bredde). Month er smalere. Comment history og Compare dates (▴) får ikke lenger sidescroll: tabellen flytter seg til venstre når visualet er smalt, og søylediagrammet krymper. Comment history har også en tabell med tallene per måned (som i Compare dates). Øverst til høyre i begge står avhukningene *Categories* (radene med aldersfordelingen), *Table* og *History* (søylediagrammet), alle på som standard. I versjonene til en måned går *‹ All months* (eller Esc) tilbake, og søylediagrammet vises ikke der. **v1.24.1:** tallene står i rekkefølgen alderskategoriene, Gross WIP, Net On Account og Total WIP. **v1.24:** *Selected*/*All* og måneden står til høyre på samme linje som lagre, ✕ og oppdater. Linjen «N rows» under tabellen er borte. Gross WIP står alltid før Net On Account (også når feltet heter noe annet med «Gross»). Kolonneoverskriftene er aldri mer enn tre linjer, og kundenavnet får mer plass før det kortes av. Når Compare lukkes med ✕, blir den en smal fane «+ Compare» til venstre, og Comment history får hele bredden; et klikk på fanen henter Compare tilbake. **v1.23:** øverst til høyre velger man måneden tabellen viser (Month; listen har månedene i Period-feltet, nyeste øverst, og er låst mens ▾ for en kunde er åpen; ulagrede endringer må lagres eller forkastes først). En tidligere måned får siste dag i måneden som Reporting Date. Ved siden av står *Selected* / *All*: *Selected* (standard) viser Gross WIP, 61-90, 91+, Net On Account og Total WIP; *All* viser alle tallene. Tallene står i rekkefølgen Gross WIP, alderskategoriene, Net On Account og Total WIP (uansett rekkefølge i feltene). **v1.22:** når versjonene til en måned er åpne, får listen kolonnene *Submitted by* (hvem som skrev teksten og når) og *Changed by* (hvem som senere endret den, *Edited*, eller tømte den, *Removed*, og når; tom så lenge teksten står). Det er én rad per kommentartekst; en tømming er slutten på teksten den fjernet (teksten vises overstreket), ikke en egen rad. Listen over de 14 månedene er som før. **v1.21:** versjonsradene er lave: datoen står under Month (uten strek), kommentaren og «hvem · tid · Replaced/Removed» under Comment, og kommentaren brytes (også lange ord) uten å legge seg over «hvem · tid». Når versjonene til en måned er åpne, vises bare den måneden (som ▾ ved en kunde); «Hide N earlier versions» henter de andre tilbake. **Kommentarhistorikk (v1.16):** ingen egen revisjonsliste lenger. Tannhjulet ligger nede i venstre hjørne av 14-månederslisten (▴), og etter koden «mc» vises kommentarhistorikken med en gang (v1.17.2: ikke noe valg å krysse av). Et nytt klikk på tannhjulet skjuler den, neste klikk viser den igjen (uten kode). Da får hver måned med tidligere versjoner lenken «2 earlier versions ▸» under kommentaren; den folder ut versjonene under måneden (når den ble lagret, kommentaren, hvem og *Replaced*/*Removed*). Tallene og aldersfordelingen på versjonsradene er fra rapporten (målene), ikke det som ble lagret. Slettede kommentarer vises også (rødt, «Comment removed»). **Aldersstolpene (v1.15)** viser alltid Net On Account (også når målet er positivt, og med minstebredde så den synes) (egen farge, *Format › History › Net On Account color*) til venstre for null / under null. Årslisten (ikke Comment history-panelet, v1.15.1) har forklaringen øverst til høyre og et søylediagram nederst: aldersfordelingen opp, Net On Account ned og Total WIP som stiplet linje. **Hele året (v1.13):** knappen ▴ ved «Latest» på kortet for måneden tabellen viser åpner en liste over hele visualet med de rullerende 14 månedene, nyeste øverst: måned, Total WIP, endring, aldersfordelingen som stablet stolpe (lengden følger Total WIP; hold musepekeren over for beløpene) og kommentaren med hvem og når. Måneder uten kommentar viser «No comment submitted» i grått. ▾ eller Esc lukker listen.

  **Breakdown (v1.9, valgfritt):** tallene i **Value group 1 (snapshot)** etter beløpet (før v1.45 **Detail values**) (f.eks. Gross WIP 0-30 / 31-60 / 61-90 / 91+ Days, Gross WIP, Net On Account) lagres sammen med kommentaren (`DetailsAtComment`). I historikken vises de første fire som en tynn stolpe under beløpet (grønn, gul, oransje, rød). Hold musepekeren over stolpen for å se alle verdiene og Total WIP nederst. Antall verdier i stolpen og fargene endres under *Format › History* (*Breakdown bar values*, *Bar color 1-4*). Krever [`DriftOppdrag_Details_SQL.txt`](AssessmentVisual/dist/DriftOppdrag_Details_SQL.txt), Refresh Preview i Power Query og de nye målene `[Historikk]` og `[Revisjoner]`. Kommentarer lagret før dette har ingen stolpe.

  **Period (v1.10, valgfritt; v1.12 uten Year/Month):** legg månedskolonnen (f.eks. `Dato[ÅrMåned]`) i feltet **Period**, og bytt `[Statusdato]` med versjonen i punkt 4b i [`DriftOppdrag_DAX.txt`](AssessmentVisual/dist/DriftOppdrag_DAX.txt). Tabellen viser og lagrer alltid siste måned i dataene (det er ingen Year/Month-velger i visualen). Historikken viser alltid rullerende 14 måneder (v1.16.1): måneden før samme måned i fjor til og med måneden tabellen viser (januar 2027: desember 2025 – januar 2027). Målene må gi én måned til (15), så den eldste også får endringen. «Latest» står på måneden tabellen viser og har en stiplet ramme rundt seg. Måneder uten kommentar viser «No comment submitted». Eldre kommentarer samles i kvartaler til venstre. Fjern Topp N-filteret på visualen og bruk *Format › Table › Top N rows* (10) med *Sort by* = beløpskolonnen; *Top N by size* for opp- og nedskrivninger. Datofilteret på siden må slippe gjennom de siste 15 månedene, ellers mangler beløpene fra rapporten i historikken (med ÅrMåned-slicer: se punkt 4c).

  **Topp 10:** Filtre på visualen › `BillToCustomerNumber` › *Topp N* › 10 etter `[WIP]`. For opp- og nedskrivninger: etter et mål med `ABS ( … )`, så store nedskrivninger også kommer med.

  **Slik oppfører den seg**
  - Verktøylinjen viser «Status as of 30.11.2026 · November 2026». Kommentarer lagres på den måneden.
  - Har kunden ingen kommentar for måneden, vises siste tidligere kommentar i grått («Okt: …», «Des 2025: …»). *Bruk* (eller Ctrl+Enter i feltet) tar den med, så kan den endres før lagring.
  - Velges en annen dato i datofilteret, følger måned, tall og kommentarer med. Står filteret på «Alle», brukes `[MaxDate]` (siste dato).
  - Mangler statusdatoen, står det «Statusdato mangler» i rødt, og lagring sperres.

- [ ] **7. Test**
  Slå på puls-knappen (Format › Toolbar › Innstillinger), klikk den, skriv passordet `admin` og trykk *Start test* (alle steg grønne), skriv en kommentar og lagre. Sjekk i Query editor:
  ```sql
  SELECT * FROM dbo.vw_DriftOppdragComment ORDER BY ModifiedAt DESC;
  ```

## Endre andres kommentarer

Alle kan endre og tømme alle rader. Den som lagrer sist, vinner; det gis ingen konfliktmelding. Den forrige versjonen, med hvem som skrev den og når, ligger i `vw_DriftOppdragCommentHistory`. (Ratejustering/`vw_Assessment` har fortsatt konfliktsjekk.)

## Hvordan snapshot fungerer

- Beløpet og statusdatoen (`SnapshotDate`) lagres hver gang raden lagres med en endring i kategori eller kommentar. Datoen er den samme som visualen viser («Status per 30.11.2026»). Endres bare tallet i kilden, står det gamle snapshot-beløpet til noen lagrer raden på nytt. Snapshot-beløpet vises ikke i rapporten, men ligger i `AmountAtComment` og `SnapshotDate` i viewene og historikken (for revisjon).
- Tømmes både kategori og kommentar, slettes raden. Siste versjon, med beløp og hvem som tømte den, ligger i historikken.
- Faller en kunde ut av topp 10 neste måned, ligger kommentaren trygt på sin måned.
- Brukes ikke feltet *Snapshot-beløp*, lagres `Amount` som tom. Uten feltet *Statusdato* lagres `SnapshotDate` som tom.

## Tømme tabellene

[`DriftOppdrag_Tom_tabeller_SQL.txt`](AssessmentVisual/dist/DriftOppdrag_Tom_tabeller_SQL.txt) sletter kommentarer, all historikk og lagringsloggen, for alle rapporter eller én (`@Rapport`). Kjørt som det er, viser det bare hvor mange rader som ville blitt slettet. Det sletter først når `@Bekreft = N'TØM'`. Kan ikke angres. Lukk Power BI Desktop først. Kopien for Fabric (`DriftOppdragCommentVersion`) tømmes også.

## Speiling til Fabric

Fabric kan ikke speile historikktabellene (`DriftOppdragCommentHistory`, `AssessmentHistory`). [`Fabric_speiling_1_AzureSQL_SQL.txt`](AssessmentVisual/dist/Fabric_speiling_1_AzureSQL_SQL.txt) kjøres i Azure SQL. Den lager vanlige kopier med primærnøkkel (`DriftOppdragCommentVersion`, `AssessmentVersion`), som en trigger holder oppdatert, og kopierer historikken som finnes. [`Fabric_speiling_2_Fabric_SQL.txt`](AssessmentVisual/dist/Fabric_speiling_2_Fabric_SQL.txt) kjøres i Fabrics SQL analytics endpoint og lager viewene på nytt der (`vw_DriftOppdragComment`, `vw_DriftOppdragCommentHistory`), fordi views ikke speiles. SQL-serveren må ha system-assigned managed identity satt som primær identity.

Historikk for én rad:
```sql
SELECT * FROM dbo.vw_DriftOppdragCommentHistory
WHERE Report = N'WIP' AND RowKey = N'202611|100234' ORDER BY ValidFrom;
```

## Publisering til Service: «XML Parsing failed … Illegal xml character»

Versjon 1.2 og eldre la et usynlig kontrolltegn i oppdater-filteret. Filteret lagres i rapporten og sendes med i spørringen via gatewayen, som er XML, og der er tegnet ulovlig. Desktop merket ingenting.

Rettet i **v1.3.0.0**. For rapporter som allerede har det gamle filteret:
1. Importer `…1.45.3.0.pbiviz` (eller nyere) i Power BI Desktop.
2. Åpne hver side med Vurderingstabell, så visualen laster data. Den bytter da ut det gamle filteret automatisk.
3. **Lagre** rapporten og publiser på nytt.

## Oppdatering av data etter lagring

Visualen lagrer rett i databasen, men det den *viser*, kommer fra datamodellen i Power BI. Power BI husker svarene på spørringer den allerede har gjort, så samme spørring gir det gamle svaret. Det vanlige kallet for «hent data på nytt» fra en visual (`refreshHostData`) er sperret av Microsoft for visualer som ikke er godkjent av dem.

Derfor bruker visualen et triks: den legger et filter på seg selv som alltid er sant, men litt forskjellig hver gang (for eksempel «Kundenummer inneholder ikke `~§r7`»). Da blir spørringen ny, og Power BI må spørre databasen. Bare denne visualen påvirkes; alle rader vises som før.

- Trikset kjøres **automatisk etter lagring**, og når du klikker **oppdater-knappen** (pila) i verktøylinjen.
- Etter knappen står det «Oppdatert hh:mm». Kom det ikke data innen 10 sekunder, står det «Fikk ikke hentet nye data automatisk. Trykk Oppdater (Refresh) i Power BI».
- Det du nettopp lagret, vises uansett, også om dataene ikke er hentet ennå.
- Viewene må være **DirectQuery**: Modellvisning › velg `vw_DriftOppdrag_…` › Egenskaper › Avansert › Lagringsmodus. Med Import har Power BI bare en kopi og kan ikke hente ferskt før datasettet oppdateres. I Power BI Service krever DirectQuery gatewayen fra OPPSETT.md, Del C.
- Andre visualer på siden (summer, kort) oppdateres ikke av trikset. Trengs det, bruk automatisk sideoppdatering (Format › Sideoppdatering › Endringsregistrering på `MAX ( vw_DriftOppdragComment[ModifiedAt] )`). I Service krever korte intervaller Premium-/Fabric-kapasitet.

Trikset er laget uten å kunne testes i ekte Power BI. Sier visualen «Fikk ikke hentet nye data automatisk» i Desktop med DirectQuery, gi beskjed.

## Tilkoblingstest

Puls-knappen (lengst til høyre i verktøylinjen) åpner tilkoblingstesten. Den er skjult som standard: slå på **Format › Toolbar › Innstillinger (tilkoblingstest)** når du trenger den. Passord: `admin`. Passordet skjuler bare testen for vanlige brukere; det står i visualens kode og er ingen sikkerhetssperre. Feiler en lagring, ser brukeren bare feilmeldingen og beskjed om at rapporteier kan kjøre testen.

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
