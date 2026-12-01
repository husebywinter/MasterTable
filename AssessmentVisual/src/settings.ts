"use strict";

import { formattingSettings } from "powerbi-visuals-utils-formattingmodel";

import FormattingSettingsCard = formattingSettings.SimpleCard;
import FormattingSettingsSlice = formattingSettings.Slice;
import FormattingSettingsModel = formattingSettings.Model;

export const SORT_NONE = "";
export const SORT_DIRECTIONS = [
    { value: "desc", displayName: "Høyest til lavest" },
    { value: "asc", displayName: "Lavest til høyest" }
];

export const DEFAULT_CATEGORIES = "Justert; Ikke justert; Kan ikke justeres";

/** Connection to the Azure Function App that writes to Azure SQL. */
class WriteBackCard extends FormattingSettingsCard {
    endpoint = new formattingSettings.TextInput({
        name: "endpoint",
        displayName: "Function URL",
        description: "…/api/assessment/save (vw_Assessment) eller …/api/driftoppdrag/save (Driftsrapport Oppdrag)",
        placeholder: "https://<app>.azurewebsites.net/api/assessment/save",
        value: ""
    });

    functionKey = new formattingSettings.TextInput({
        name: "functionKey",
        displayName: "Function key",
        description: "Sendes som ?code= i URL-en. Lagres i rapporten og er synlig for alle som kan redigere den.",
        placeholder: "function key",
        value: ""
    });

    context = new formattingSettings.TextInput({
        name: "context",
        displayName: "Kontekst",
        description: "Skiller rapporter, f.eks. Ratejustering. For driftoppdrag: WIP, Kundefordringer, OppNedskrivning eller Risiko.",
        placeholder: "Ratejustering",
        value: ""
    });

    refreshAfterSave = new formattingSettings.ToggleSwitch({
        name: "refreshAfterSave",
        displayName: "Oppdater data etter lagring",
        description: "Spør modellen på nytt (nyttig med DirectQuery mot vw_Assessment)",
        value: true
    });

    name: string = "writeBack";
    displayName: string = "Write-back";
    slices: Array<FormattingSettingsSlice> = [this.endpoint, this.functionKey, this.context, this.refreshAfterSave];
}

class TableCard extends FormattingSettingsCard {
    title = new formattingSettings.TextInput({
        name: "title",
        displayName: "Tittel",
        placeholder: "Tittel",
        value: ""
    });

    fontSize = new formattingSettings.NumUpDown({
        name: "fontSize",
        displayName: "Tekststørrelse",
        value: 12
    });

    showCategory = new formattingSettings.ToggleSwitch({
        name: "showCategory",
        displayName: "Vis kategori",
        description: "Slå av for bare kommentar. Feltet Kategori (lagret) trengs da ikke.",
        value: true
    });

    categories = new formattingSettings.TextInput({
        name: "categories",
        displayName: "Kategorier",
        description: "Valgene i nedtrekkslisten, skilt med semikolon. Må finnes i dbo.AssessmentCategory.",
        placeholder: DEFAULT_CATEGORIES,
        value: DEFAULT_CATEGORIES
    });

    categoryHeader = new formattingSettings.TextInput({
        name: "categoryHeader",
        displayName: "Overskrift kategori",
        placeholder: "Kategori",
        value: "Kategori"
    });

    commentHeader = new formattingSettings.TextInput({
        name: "commentHeader",
        displayName: "Overskrift kommentar",
        placeholder: "Kommentar",
        value: "Kommentar"
    });

    colorCategories = new formattingSettings.ToggleSwitch({
        name: "colorCategories",
        displayName: "Fargekod kategorier",
        value: true
    });

    /** Items are the value columns of the current data; filled in by the visual (see Visual.fillSortItems). */
    sortColumn = new formattingSettings.ItemDropdown({
        name: "sortColumn",
        displayName: "Sorter etter",
        description: "Verdikolonnen tabellen sorteres etter når den åpnes. Klikk på en overskrift for å sortere annerledes.",
        items: [{ value: SORT_NONE, displayName: "Ingen (rekkefølge fra Power BI)" }],
        value: { value: SORT_NONE, displayName: "Ingen (rekkefølge fra Power BI)" }
    });

    sortDirection = new formattingSettings.ItemDropdown({
        name: "sortDirection",
        displayName: "Sorteringsrekkefølge",
        items: SORT_DIRECTIONS,
        value: SORT_DIRECTIONS[0]
    });

    name: string = "table";
    displayName: string = "Tabell";
    slices: Array<FormattingSettingsSlice> = [
        this.title, this.fontSize, this.showCategory, this.categories, this.categoryHeader, this.commentHeader, this.colorCategories,
        this.sortColumn, this.sortDirection
    ];
}

const toggle = (name: string, displayName: string, value: boolean, description?: string) =>
    new formattingSettings.ToggleSwitch({ name, displayName, description, value });

/** Which toolbar controls are shown. */
class ToolbarCard extends FormattingSettingsCard {
    showSave = toggle("showSave", "Lagre", true, "Ctrl+S lagrer også når knappen er skjult");
    showDiscard = toggle("showDiscard", "Forkast", true);
    showDownload = toggle("showDownload", "Eksporter til Excel", false);
    showRefresh = toggle("showRefresh", "Hent oppdaterte data", true);
    showAdmin = toggle("showAdmin", "Innstillinger (tilkoblingstest)", false, "Slå på for å kjøre tilkoblingstesten (passord admin)");
    showSearch = toggle("showSearch", "Søkefelt", false);
    showStatusDate = toggle("showStatusDate", "Statusdato", true, "«Status per 30.11.2026 · november 2026». Lagring sperres fortsatt hvis datoen mangler.");
    showOnlyChanged = toggle("showOnlyChanged", "Bare endrede", false);

    name: string = "toolbar";
    displayName: string = "Verktøylinje";
    slices: Array<FormattingSettingsSlice> = [
        this.showSave, this.showDiscard, this.showDownload, this.showRefresh, this.showAdmin, this.showSearch, this.showOnlyChanged, this.showStatusDate
    ];
}

export class VisualFormattingSettingsModel extends FormattingSettingsModel {
    tableCard = new TableCard();
    toolbarCard = new ToolbarCard();
    writeBackCard = new WriteBackCard();

    cards = [this.tableCard, this.toolbarCard, this.writeBackCard];
}
