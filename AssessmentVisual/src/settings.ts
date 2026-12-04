"use strict";

import { formattingSettings } from "powerbi-visuals-utils-formattingmodel";

import FormattingSettingsCard = formattingSettings.SimpleCard;
import FormattingSettingsSlice = formattingSettings.Slice;
import FormattingSettingsModel = formattingSettings.Model;

export const SORT_NONE = "";
export const SORT_DIRECTIONS = [
    { value: "desc", displayName: "Highest to lowest" },
    { value: "asc", displayName: "Lowest to highest" }
];

export const DEFAULT_CATEGORIES = "Justert; Ikke justert; Kan ikke justeres";

/** Connection to the Azure Function App that writes to Azure SQL. */
class WriteBackCard extends FormattingSettingsCard {
    endpoint = new formattingSettings.TextInput({
        name: "endpoint",
        displayName: "Function URL",
        description: "…/api/assessment/save (vw_Assessment) or …/api/driftoppdrag/save (Driftsrapport Oppdrag)",
        placeholder: "https://<app>.azurewebsites.net/api/assessment/save",
        value: ""
    });

    functionKey = new formattingSettings.TextInput({
        name: "functionKey",
        displayName: "Function key",
        description: "Sent as ?code= in the URL. Stored in the report and visible to everyone who can edit it.",
        placeholder: "function key",
        value: ""
    });

    context = new formattingSettings.TextInput({
        name: "context",
        displayName: "Context",
        description: "Separates reports, e.g. Ratejustering. For Driftsrapport: WIP, Kundefordringer, OppNedskrivning or Risiko.",
        placeholder: "Ratejustering",
        value: ""
    });

    refreshAfterSave = new formattingSettings.ToggleSwitch({
        name: "refreshAfterSave",
        displayName: "Refresh data after saving",
        description: "Queries the model again (useful with DirectQuery)",
        value: true
    });

    name: string = "writeBack";
    displayName: string = "Write-back";
    slices: Array<FormattingSettingsSlice> = [this.endpoint, this.functionKey, this.context, this.refreshAfterSave];
}

class TableCard extends FormattingSettingsCard {
    title = new formattingSettings.TextInput({
        name: "title",
        displayName: "Title",
        placeholder: "Title",
        value: ""
    });

    fontSize = new formattingSettings.NumUpDown({
        name: "fontSize",
        displayName: "Text size",
        value: 12
    });

    showCategory = new formattingSettings.ToggleSwitch({
        name: "showCategory",
        displayName: "Show category",
        description: "Turn off for comments only. The Category (saved) field is then not needed.",
        value: true
    });

    categories = new formattingSettings.TextInput({
        name: "categories",
        displayName: "Categories",
        description: "The choices in the dropdown, separated by semicolons. Must exist in the category table in the database.",
        placeholder: DEFAULT_CATEGORIES,
        value: DEFAULT_CATEGORIES
    });

    categoryHeader = new formattingSettings.TextInput({
        name: "categoryHeader",
        displayName: "Category header",
        placeholder: "Category",
        value: "Category"
    });

    commentHeader = new formattingSettings.TextInput({
        name: "commentHeader",
        displayName: "Comment header",
        placeholder: "Comment",
        value: "Comment"
    });

    showKeyColumns = new formattingSettings.ToggleSwitch({
        name: "showKeyColumns",
        displayName: "Show row key columns",
        description: "Turn off to hide the Row key fields (e.g. customer number). They are still used to save comments.",
        value: true
    });

    colorCategories = new formattingSettings.ToggleSwitch({
        name: "colorCategories",
        displayName: "Color-code categories",
        value: true
    });

    /** Items are the value columns of the current data; filled in by the visual (see Visual.fillSortItems). */
    sortColumn = new formattingSettings.ItemDropdown({
        name: "sortColumn",
        displayName: "Sort by",
        description: "The value column the table is sorted by when it opens. Click a header to sort differently.",
        items: [{ value: SORT_NONE, displayName: "None (order from Power BI)" }],
        value: { value: SORT_NONE, displayName: "None (order from Power BI)" }
    });

    sortDirection = new formattingSettings.ItemDropdown({
        name: "sortDirection",
        displayName: "Sort order",
        items: SORT_DIRECTIONS,
        value: SORT_DIRECTIONS[0]
    });

    topN = new formattingSettings.NumUpDown({
        name: "topN",
        displayName: "Top N rows",
        description: "Only the N rows with the highest value in the Sort by column (the first value column when none). 0 = all rows. With the Period field, use this instead of a Top N filter.",
        value: 0
    });

    topNBySize = new formattingSettings.ToggleSwitch({
        name: "topNBySize",
        displayName: "Top N by size",
        description: "Rank by size regardless of sign, so large negative amounts (write-downs) are included.",
        value: false
    });

    name: string = "table";
    displayName: string = "Table";
    slices: Array<FormattingSettingsSlice> = [
        this.title, this.fontSize, this.showKeyColumns, this.showCategory, this.categories, this.categoryHeader, this.commentHeader, this.colorCategories,
        this.sortColumn, this.sortDirection, this.topN, this.topNBySize
    ];
}

const toggle = (name: string, displayName: string, value: boolean, description?: string) =>
    new formattingSettings.ToggleSwitch({ name, displayName, description, value });

/** Which toolbar controls are shown. */
class ToolbarCard extends FormattingSettingsCard {
    showSave = toggle("showSave", "Save", true, "Ctrl+S also saves when the button is hidden");
    showDiscard = toggle("showDiscard", "Discard", true);
    showDownload = toggle("showDownload", "Export to Excel", false);
    showRefresh = toggle("showRefresh", "Get updated data", false);
    showAdmin = toggle("showAdmin", "Settings (connection test)", false, "Turn on to run the connection test (password admin)");
    showSearch = toggle("showSearch", "Search box", false);
    showStatusDate = toggle("showStatusDate", "Status date", true, "«Status as of 30.11.2026 · November 2026». Saving is still blocked if the date is missing.");
    showOnlyChanged = toggle("showOnlyChanged", "Only changed", false);

    name: string = "toolbar";
    displayName: string = "Toolbar";
    slices: Array<FormattingSettingsSlice> = [
        this.showSave, this.showDiscard, this.showDownload, this.showRefresh, this.showAdmin, this.showSearch, this.showOnlyChanged, this.showStatusDate
    ];
}

/** Comment timeline for the clicked row, from the Historikk field. */
const color = (name: string, displayName: string, value: string) =>
    new formattingSettings.ColorPicker({ name, displayName, value: { value } });

class HistoryCard extends FormattingSettingsCard {
    show = toggle("show", "Show history on click", true, "Click a row to see the customer's comments per month. Needs the History field.");

    amountLabel = new formattingSettings.TextInput({
        name: "amountLabel",
        displayName: "Amount label",
        description: "Shown before the amount, e.g. WIP. Empty = the name of the Snapshot amount field.",
        placeholder: "WIP",
        value: ""
    });

    currency = new formattingSettings.TextInput({
        name: "currency",
        displayName: "Currency",
        description: "Shown after the amount in the history, e.g. NOK. Empty (default) = none.",
        placeholder: "NOK",
        value: ""
    });

    compareDateColumn = new formattingSettings.TextInput({
        name: "compareDateColumn",
        displayName: "Compare date column",
        description: "v1.43: a disconnected column of dates as numbers YYYYMMDD, e.g. CompareDato[DatoNr]. The visual filters it to the dates picked in Compare, so Daily values only computes those days. Empty = Daily values computes every day.",
        placeholder: "CompareDato[DatoNr]",
        value: ""
    });

    compareCustomerColumn = new formattingSettings.TextInput({
        name: "compareCustomerColumn",
        displayName: "Compare customer column",
        description: "v1.44: a disconnected column of customer numbers, e.g. CompareKunde[CmpKunde] (no relationship). The visual filters it to the customer shown in Compare, so Daily values only computes that customer.",
        placeholder: "CompareKunde[CmpKunde]",
        value: ""
    });

    maxEntries = new formattingSettings.NumUpDown({
        name: "maxEntries",
        displayName: "Number of months",
        description: "The latest months shown (1-36).",
        value: 36
    });

    recentMonths = new formattingSettings.NumUpDown({
        name: "recentMonths",
        displayName: "Recent months in detail",
        description: "Older months are grouped by quarter (click a quarter to open it). 0 = show every month.",
        value: 6
    });

    barSegments = new formattingSettings.NumUpDown({
        name: "barSegments",
        displayName: "Breakdown bar values",
        description: "The first Detail values drawn as a bar under the amount (0-4, 0 = no bar). The rest are only listed in the tooltip.",
        value: 4
    });

    color1 = color("color1", "Bar color 1", "#66BEA1");
    color2 = color("color2", "Bar color 2", "#EFD866");
    color3 = color("color3", "Bar color 3", "#F8992E");
    color4 = color("color4", "Bar color 4", "#E6554A");
    color5 = color("color5", "Net On Account color", "#17414D");

    name: string = "history";
    displayName: string = "History";
    slices: Array<FormattingSettingsSlice> = [this.show, this.amountLabel, this.currency, this.compareDateColumn, this.compareCustomerColumn, this.maxEntries, this.recentMonths,
        this.barSegments, this.color1, this.color2, this.color3, this.color4, this.color5];
}

export class VisualFormattingSettingsModel extends FormattingSettingsModel {
    tableCard = new TableCard();
    toolbarCard = new ToolbarCard();
    historyCard = new HistoryCard();
    writeBackCard = new WriteBackCard();

    cards = [this.tableCard, this.toolbarCard, this.historyCard, this.writeBackCard];
}
