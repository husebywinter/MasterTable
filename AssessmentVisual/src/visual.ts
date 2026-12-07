"use strict";

import powerbi from "powerbi-visuals-api";
import { FormattingSettingsService } from "powerbi-visuals-utils-formattingmodel";
import "./../style/visual.less";

import VisualConstructorOptions = powerbi.extensibility.visual.VisualConstructorOptions;
import VisualUpdateOptions = powerbi.extensibility.visual.VisualUpdateOptions;
import IVisual = powerbi.extensibility.visual.IVisual;
import IVisualHost = powerbi.extensibility.visual.IVisualHost;
import ISelectionManager = powerbi.extensibility.ISelectionManager;
import DataView = powerbi.DataView;
import DataViewMetadataColumn = powerbi.DataViewMetadataColumn;
import PrimitiveValue = powerbi.PrimitiveValue;

import { SORT_NONE, VisualFormattingSettingsModel } from "./settings";
import { AssessmentModel, DetailValue, SavedValue, SourceRow, applySaved, parseCategories, rowId } from "./model";
import { TableView, Column, FILTER_ALL, FILTER_NONE } from "./table";
import { ValueFormat, clockText, dateTimeText, keyText, parseIsoDateTime } from "./format";
import { Conflict, NetworkError, saveAssessments, validateEndpoint } from "./api";
import { RawValue, buildWorkbook, workbookBase64, workbookBlob } from "./export";
import { DiagResult, WebAccessStatus, diagnose } from "./diagnose";
import { DateFilter, KeyColumn, RefreshFilter, buildDateFilter, buildKeyFilter, buildRefreshFilter, hasIllegalXml } from "./refresh";
import { isoDate, monthKey, statusText, toDate } from "./period";
import { HistoryEntry, MonthValue, Revision, buildTimeline, parseDaily, fillReportDates, groupOlder, parseHistory, parseRevisions, shortMonth } from "./history";
import { addMonths, periodKey, pickPeriod, topN, yearWindow } from "./periods";

const SVG_NS = "http://www.w3.org/2000/svg";

/** 24x24 stroke icons (path data). */
const ICONS: Record<string, string> = {
    save: "M5 3h11l3 3v15H5z M8 3v5h7V3 M8 21v-7h8v7",
    discard: "M6 6l12 12 M18 6L6 18",
    download: "M12 4v11 M7 10l5 5 5-5 M5 20h14",
    refresh: "M20 12a8 8 0 1 1-2.34-5.66 M20 4v4.5h-4.5",
    admin: "M3 12h4l3-8 4 16 3-8h4"
};

const ADMIN_PASSWORD = "admin";

const WEB_ACCESS: Record<number, WebAccessStatus> = {
    [powerbi.PrivilegeStatus.Allowed]: "Allowed",
    [powerbi.PrivilegeStatus.NotDeclared]: "NotDeclared",
    [powerbi.PrivilegeStatus.NotSupported]: "NotSupported",
    [powerbi.PrivilegeStatus.DisabledByAdmin]: "DisabledByAdmin"
};

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Dec 2026" */
const longMonth = (key: number) => `${MONTH_NAMES[(key % 100) - 1]} ${Math.floor(key / 100)}`;

/** "2 Dec, 12:34" (with the year when it is not this year). */
function shortDateTime(d: Date): string {
    const year = d.getFullYear() !== new Date().getFullYear() ? ` ${d.getFullYear()}` : "";
    return `${d.getDate()} ${MONTH_NAMES[d.getMonth()]}${year}, ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** A comment text in a month's versions (v1.22): who submitted it, and who changed or cleared it (null while it stands). */
interface CommentText {
    text: string;
    by: string | null;
    at: Date | null;
    date: Date | null;
    end: { by: string | null; at: Date | null; kind: "edited" | "removed" } | null;
}

/** v1.35: one action on a month's comment, for the versions log. */
interface CommentEvent {
    kind: "submitted" | "edited" | "removed";
    text: string;
    /** v1.40: for an edit, the text before it. */
    before?: string;
    by: string | null;
    at: Date | null;
}

/** v1.26: the hover also shows the month (or date) before and the change. */
interface TipCompare {
    /** This month and the one before, e.g. ["Nov 26", "Oct 26"]. */
    names: [string, string];
    details: DetailValue[];
    amount: number | null;
}

interface ColumnIndex {
    keys: number[];
    shown: number[];
    /** v1.45: the value columns shown (the open value group) and After comment columns (positions in cols). */
    values: number[];
    afterComment: number[];
    /** The amount saved with the comment: the first measure of Value group 1 (snapshot); -1 when none. */
    amount: number;
    /** The other measures of Value group 1, saved with the comment and used in the history and Compare. */
    details: number[];
    category: number;
    comment: number;
    user: number;
    statusDate: number;
    history: number;
    revisions: number;
    daily: number;
    period: number;
    /** Key and info columns among the visible ones (the row label in the history panel). */
    labelCount: number;
}

export class Visual implements IVisual {
    private readonly host: IVisualHost;
    private readonly selectionManager: ISelectionManager;
    private readonly formattingSettingsService = new FormattingSettingsService();
    private settings: VisualFormattingSettingsModel;

    private readonly titleEl: HTMLElement;
    /** v1.23: the month shown (top right) and Selected / All values. */
    /** v1.35: the month picker is a button with its own list right under it (a native list opened far away in Power BI). */
    private readonly periodEl: HTMLButtonElement;
    private readonly periodMenu: HTMLDivElement;
    private readonly periodWrap: HTMLSpanElement;
    private readonly viewEl: HTMLElement;
    private chosenPeriod: number | null = null;
    /** v1.45: the value group shown (1-3; the first by position at the start) and the groups offered, in button order. */
    private activeGroup: number | null = null;
    private groupList: Array<{ group: number; name: string }> = [];
    /** v1.45: ▴ at the bottom shows Compare and Comment history under the table; off at the start. */
    private showPanels = false;
    /** v1.33: the button's state before ▾ on a customer turned it off; ▴ brings it back. */
    private panelsBeforeDrill = false;
    private readonly panelsEl: HTMLButtonElement;
    /** v1.29: the months with values (the month picker leaves out e.g. Dec 26 before it has numbers). */
    private filledPeriods: number[] = [];
    /** Role of each visible column, for hiding key and detail columns without reloading the data. */
    private columnRoles: Array<"key" | "info" | "after" | "month" | "date" | "other"> = [];
    private readonly statusEl: HTMLElement;
    private readonly messageEl: HTMLElement;
    private readonly diagEl: HTMLElement;
    private testing = false;
    private readonly filterEl: HTMLSelectElement;
    private readonly searchEl: HTMLInputElement;
    private readonly changedEl: HTMLInputElement;
    private readonly changedLabel: HTMLLabelElement;
    private readonly buttons: Record<string, HTMLButtonElement> = {};
    private readonly table: TableView;

    private model: AssessmentModel | null = null;
    private columns: Column[] = [];
    /** Format string per visible column (measures only), for the Excel export. */
    private formats: Array<string | undefined> = [];
    private user: string | null = null;
    private saving = false;
    /** Rows the server reported as changed by someone else: id -> tooltip. */
    private conflicts = new Map<string, string>();
    /** Batch id of a save that may have reached the server; reused on retry while the edits are unchanged. */
    private pendingBatch: { id: string; snapshot: string } | null = null;
    private lastContext = "";
    /** Rows saved in this session, shown until the report data catches up (see applySaved). */
    private readonly saved = new Map<string, SavedValue>();
    /** Set after save + refresh: the next data load tells the user if the data is still behind. */
    private checkAfterSave = false;
    /** Status text of the last save, restored when fresh data replaces the "not updated" note. */
    private savedStatus = "";
    /** Rows still shown from the save (report data behind), as of the last data load. */
    private staleRows = 0;
    private staleTimer: number | null = null;
    /** The connection test is behind a password; unlocked until the report is reloaded. */
    private adminUnlocked = false;
    /** Key columns of the current data, for the refresh filter. */
    private keyColumns: KeyColumn[] = [];
    private refreshCounter = 0;
    /** Set while waiting for fresh data after the refresh button; the timer reports a refresh that never came. */
    private refreshWait: { timer: number; report: boolean } | null = null;
    private selfFilterEnabled = false;
    /** v1.43: the filters on the visual itself: the refresh trick and the Compare dates (applied together). */
    private refreshFilter: RefreshFilter | null = null;
    private dateFilter: DateFilter | null = null;
    private customerFilter: DateFilter | null = null;
    /** v1.44.1: the Compare filters are only sent with the Daily values field. */
    private hasDailyField = false;
    private dateFilterKey = "";
    /** v1.44.2: the report has Compare filters saved (e.g. a customer from v1.44): replaced on the first sync. */
    private staleCompare = false;
    /** Month (YYYYMM) of the Statusdato field; null when not in use or blank. */
    private statusMonth: number | null = null;
    /** The status date as YYYY-MM-DD, saved with the snapshot amount; null when blank. */
    private statusIso: string | null = null;
    /** Statusdato is in the field well but has no value: saving is blocked. */
    private statusMissing = false;
    private readonly badgeEl: HTMLElement;
    /** Value columns (id = queryName) and their position among the visible columns, for "Sorter etter". */
    private valueColumns: Array<{ id: string; header: string; col: number }> = [];
    /** v1.45: every measure of the groups offered (id = queryName), for the Sort by list in the format pane. */
    private sortableColumns: Array<{ id: string; header: string }> = [];
    /** A refresh filter saved by v1.2 or older contains a control character; replaced once per session. */
    private filterChecked = false;
    private readonly format: ValueFormat;
    /** History timeline: raw Historikk value and row label per row id, and the row shown. */
    private readonly historyEl: HTMLElement;
    private historyRows = new Map<string, { label: string; value: unknown; revisions: unknown; customer: string }>();
    /** Customer (row key without the month) whose history is shown, so it stays open when the month changes. */
    private historyCustomer: string | null = null;
    /** Period field: months in the data, the newest month (the one shown and saved), and each customer's values per month. */
    private periods: number[] = [];
    private selectedPeriod: number | null = null;
    private monthly = new Map<string, Map<number, MonthValue>>();
    /** Daily values field (v1.20): each customer's values per day (YYYY-MM-DD), for Compare. */
    private daily = new Map<string, Map<string, MonthValue>>();
    private historyId: string | null = null;
    /** Months (YYYYMM) whose earlier versions are unfolded in the year list (v1.16). */
    private openRevMonths = new Set<number>();
    /** Watches the timeline width to show or hide the ‹ › arrows. */
    private trackObserver: ResizeObserver | null = null;
    /** Quarters of older months the user opened in the timeline ("Q1 26"). */
    private openQuarters = new Set<string>();
    /** Quarter just opened: the timeline scrolls to it on the next draw. */
    private scrollToQuarter: string | null = null;
    /** "Show comment history" off (default): cleared months and earlier versions are left out. */
    private hideRemoved = true;
    /** "Show comment history" off (default): no earlier versions in the year list. */
    private hideRevisions = true;
    /** The history's settings menu (gear) is open. */
    private historyMenuOpen = false;
    /** The gear menu asks for a code first (once per session of the visual). */
    private historyUnlocked = false;
    /** The year list (v1.13): every month of the year, newest first, over the whole visual. */
    private yearOpen = false;
    /** v1.25: the parts shown in Comment history and Compare dates (the checkboxes at the top). */
    private yearShow = { categories: true, table: true, history: true };
    private cmpShow = { categories: true, table: true, history: true };
    private yearData: { who: string; from: number; to: number; label: string; entries: HistoryEntry[];
        revisions: Map<number, Revision[]> } | null = null;
    private readonly yearEl: HTMLElement;
    /** Tooltip for the breakdown bar (fixed, so the history panel does not clip it). */
    private readonly tipEl: HTMLElement;
    private hasHistoryField = false;
    private hasRevisionsField = false;
    /** Month view (v1.17): the customer (row key without the month) whose months fill the table; null = all customers. */
    private drillCustomer: string | null = null;
    /** Position of the Month column in the month view (newest first), -1 otherwise. */
    private drillMonthCol = -1;
    private lastDataView: DataView | undefined;
    /** Comment history opened by itself once, on the first row (v1.18); not again after the user closes it. */
    /** Compare card next to Latest (v1.18): shown, and the two dates (YYYY-MM-DD; null = the default). */
    private compareOn = true;
    private compareDates: string[] | null = null;
    /** The Compare box and its date list (v1.19). */
    private readonly compareEl: HTMLElement;
    private compareListOpen = false;
    /** The open date picker (v1.20.2). */
    private datePickerEl: HTMLElement | null = null;
    private compareCtx: { customer: string; who: string; latest: number; label: string } | null = null;
    private snapshotHeader = "";

    constructor(options: VisualConstructorOptions) {
        this.host = options.host;
        this.selectionManager = this.host.createSelectionManager();
        this.format = new ValueFormat(this.host.locale || "nb-NO");

        const root = options.element;
        root.classList.add("assessment-visual");

        const header = document.createElement("div");
        header.className = "at-header";
        const top = document.createElement("div");
        top.className = "at-top";
        this.titleEl = document.createElement("div");
        this.titleEl.className = "at-title";
        top.append(this.titleEl);
        // v1.23: top right, the month shown on Month and which numbers are shown
        const right = document.createElement("div");
        right.className = "at-top-right";
        this.viewEl = document.createElement("div");
        this.viewEl.className = "at-seg";
        this.viewEl.setAttribute("role", "group");
        this.viewEl.setAttribute("aria-label", "Value group shown");
        this.periodWrap = document.createElement("span");
        this.periodWrap.className = "at-period-wrap";
        this.periodEl = document.createElement("button");
        this.periodEl.type = "button";
        this.periodEl.className = "at-period";
        this.periodEl.title = "Month shown";
        this.periodEl.setAttribute("aria-label", "Month shown");
        this.periodEl.setAttribute("aria-haspopup", "listbox");
        this.periodMenu = document.createElement("div");
        this.periodMenu.className = "at-period-menu";
        this.periodMenu.setAttribute("role", "listbox");
        this.periodMenu.hidden = true;
        this.periodEl.addEventListener("click", () => this.togglePeriodMenu(this.periodMenu.hidden));
        this.periodWrap.append(this.periodEl, this.periodMenu);
        document.addEventListener("mousedown", e => {
            if (!this.periodMenu.hidden && !this.periodWrap.contains(e.target as Node)) this.togglePeriodMenu(false);
        });
        this.periodWrap.addEventListener("keydown", e => {
            if (e.key === "Escape" && !this.periodMenu.hidden) {
                e.stopPropagation();
                this.togglePeriodMenu(false);
                this.periodEl.focus();
            }
        });
        // v1.45: ▴ at the bottom shows Compare and Comment history under the table (for the clicked customer, else the first row)
        this.panelsEl = document.createElement("button");
        this.panelsEl.type = "button";
        this.panelsEl.className = "at-pull";
        // v1.45: shown only while the panels are away; ✕ on Comment history puts them away again
        this.panelsEl.textContent = "▴";
        this.panelsEl.title = "Show Compare and Comment history";
        this.panelsEl.setAttribute("aria-label", this.panelsEl.title);
        this.panelsEl.addEventListener("click", () => {
            this.showPanels = true;
            if (this.historyId === null && this.historyEnabled()) {
                const first = this.table.visibleRows()[0];
                if (first) {
                    this.historyId = first.id;
                    this.historyCustomer = this.historyRows.get(first.id)?.customer ?? null;
                    this.table.setSelected(first.id);
                }
            }
            this.renderHistory();
        });
        right.append(this.viewEl, this.periodWrap);
        header.appendChild(top);

        const toolbar = document.createElement("div");
        toolbar.className = "at-toolbar";
        this.addButton(toolbar, "save", "Save to the database (Ctrl+S)", () => void this.save());
        this.addButton(toolbar, "discard", "Discard changes", () => this.discard());
        this.addButton(toolbar, "download", "Export to Excel (rows shown)", () => void this.exportXlsx());
        this.addButton(toolbar, "refresh", "Get updated data", () => this.refreshData(true));
        this.addButton(toolbar, "admin", "Settings (connection test for the report owner)", () => this.openAdmin());

        this.searchEl = document.createElement("input");
        this.searchEl.type = "search";
        this.searchEl.className = "at-search";
        this.searchEl.placeholder = "Search…";
        this.searchEl.setAttribute("aria-label", "Search the table");
        this.searchEl.addEventListener("input", () => this.table.setSearch(this.searchEl.value));
        toolbar.appendChild(this.searchEl);

        this.filterEl = document.createElement("select");
        this.filterEl.className = "at-filter";
        this.filterEl.setAttribute("aria-label", "Filter by category");
        this.filterEl.addEventListener("change", () => this.table.setCategoryFilter(this.filterEl.value));
        toolbar.appendChild(this.filterEl);

        const changedLabel = this.changedLabel = document.createElement("label");
        changedLabel.className = "at-check";
        this.changedEl = document.createElement("input");
        this.changedEl.type = "checkbox";
        this.changedEl.addEventListener("change", () => this.table.setOnlyChanged(this.changedEl.checked));
        changedLabel.append(this.changedEl, document.createTextNode("Only changed"));
        toolbar.appendChild(changedLabel);

        this.badgeEl = document.createElement("span");
        this.badgeEl.className = "at-badge";
        toolbar.appendChild(this.badgeEl);

        this.statusEl = document.createElement("span");
        this.statusEl.className = "at-status";
        toolbar.appendChild(this.statusEl);
        // v1.24: Selected / All and the month on the line of Save, ✕ and refresh, at the right end
        toolbar.appendChild(right);
        header.appendChild(toolbar);
        root.appendChild(header);

        this.diagEl = document.createElement("div");
        this.diagEl.className = "at-diag";
        this.diagEl.style.display = "none";
        root.appendChild(this.diagEl);

        this.messageEl = document.createElement("div");
        this.messageEl.className = "at-message";
        root.appendChild(this.messageEl);

        this.table = new TableView(root, {
            onCategory: (id, v) => this.edit(id, () => this.model.setCategory(id, v)),
            onComment: (id, v) => this.edit(id, () => this.model.setComment(id, v)),
            onRevert: id => this.edit(id, () => this.model.revert(id)),
            onUsePrevious: id => {
                const prev = this.model?.row(id)?.previous;
                if (prev) this.edit(id, () => this.model.setComment(id, prev.text));
            },
            onSave: () => void this.save(),
            onRowClick: id => this.toggleHistory(id),
            onDrill: id => this.toggleDrill(id)
        });

        // Compare (its own box, left) and Comment history side by side (v1.19)
        const historyWrap = document.createElement("div");
        historyWrap.className = "at-history-wrap";
        this.compareEl = document.createElement("div");
        this.compareEl.className = "at-history at-compare";
        this.compareEl.style.display = "none";
        this.historyEl = document.createElement("div");
        this.historyEl.className = "at-history";
        this.historyEl.style.display = "none";
        historyWrap.append(this.compareEl, this.historyEl);
        root.append(this.panelsEl, historyWrap);
        this.yearEl = document.createElement("div");
        this.yearEl.className = "at-year";
        this.yearEl.style.display = "none";
        root.appendChild(this.yearEl);
        this.tipEl = document.createElement("div");
        this.tipEl.className = "at-bar-tip";
        this.tipEl.setAttribute("role", "tooltip");
        this.tipEl.style.display = "none";
        root.appendChild(this.tipEl);
        // Esc closes the year list
        document.addEventListener("keydown", e => {
            if (e.key !== "Escape") return;
            if (this.datePickerEl) {
                this.closeDatePicker();
                return;
            }
            if (this.compareListOpen) {
                this.compareListOpen = false;
                this.renderYear();
            }
            if (this.yearOpen && this.openRevMonths.size) {
                this.openRevMonths.clear();
                this.renderYear();
                return;
            }
            if (this.yearOpen) {
                this.yearOpen = false;
                this.renderYear();
            }
        });
        // A click outside the gear menu closes it
        document.addEventListener("click", () => this.closeDatePicker());
        document.addEventListener("click", e => {
            if (!this.historyMenuOpen || (e.target as HTMLElement).closest?.(".at-history-settings")) return;
            this.historyMenuOpen = false;
            this.yearEl.querySelector(".at-history-menu")?.remove();
            this.yearEl.querySelector(".at-history-gear")?.classList.remove("on");
        });

        root.addEventListener("contextmenu", (e: MouseEvent) => {
            if ((e.target as HTMLElement).closest("input, select")) return;
            e.preventDefault();
            this.selectionManager.showContextMenu({}, { x: e.clientX, y: e.clientY });
        });

        // Until the first update (settings and data), show the default toolbar, not every control
        this.settings = new VisualFormattingSettingsModel();
        this.applyToolbar();
        this.filterEl.style.display = "none";
        this.table.element.style.display = "none";
        this.updateButtons();
        this.showMessage("Loading…");
    }

    public update(options: VisualUpdateOptions): void {
        this.host.eventService.renderingStarted(options);
        try {
            const dataView = options.dataViews?.[0];
            this.settings = this.formattingSettingsService.populateFormattingSettingsModel(VisualFormattingSettingsModel, dataView);
            this.selfFilterEnabled = dataView?.metadata?.objects?.general?.selfFilterEnabled === true;
            this.titleEl.textContent = this.settings.tableCard.title.value;

            const context = this.settings.writeBackCard.context.value.trim();
            if (context !== this.lastContext && this.model?.changeCount) {
                this.model.discard();
                this.setStatus("The context changed – unsaved changes were discarded.", true);
            }
            this.lastContext = context;

            if (options.type & powerbi.VisualUpdateType.Data) {
                if (dataView?.metadata?.segment && this.host.fetchMoreData(true)) {
                    this.setStatus("Loading more rows…");
                    this.host.eventService.renderingFinished(options);
                    return;   // update() is called again with the next segment
                }
                this.noteRefreshed();
                this.lastDataView = dataView;
                this.loadData(dataView);
                this.replaceOldFilter(options, dataView);
            }
            this.fillSortItems(dataView);
            this.render();
            this.host.eventService.renderingFinished(options);
        } catch (err) {
            this.host.eventService.renderingFailed(options, String(err));
            throw err;
        }
    }

    public getFormattingModel(): powerbi.visuals.FormattingModel {
        return this.formattingSettingsService.buildFormattingModel(this.settings);
    }

    // ── Data ────────────────────────────────────────────────────────────────

    private loadData(dataView: DataView | undefined): void {
        const cols = dataView?.table?.columns ?? [];
        const missing: string[] = [];
        if (!cols.some(c => c.roles?.key)) missing.push("Row key");
        if (this.settings.tableCard.showCategory.value && !cols.some(c => c.roles?.category)) missing.push("Category (saved)");
        if (!cols.some(c => c.roles?.comment)) missing.push("Comment (saved)");
        if (missing.length > 0) {
            this.model = null;
            this.showMessage("Add fields to: " + missing.join(", "));
            return;
        }

        // v1.45: the value groups with measures, in button order; the open one stays while it is offered
        this.groupList = this.settings.valueGroupsCard.groups().filter(g => cols.some(c => c.roles?.[`valueGroup${g.group}`]));
        if (!this.groupList.some(g => g.group === this.activeGroup)) this.activeGroup = this.groupList[0]?.group ?? null;
        const idx = Visual.indexColumns(cols, this.activeGroup);
        this.keyColumns = idx.keys.map(i => cols[i]);
        this.columns = idx.shown.map(i => ({ header: cols[i].displayName, numeric: Visual.isNumeric(cols[i]) }));
        this.columnRoles = idx.shown.map((i, n) => idx.keys.includes(i) ? "key" : n < idx.labelCount ? "info"
            : idx.afterComment.includes(i) ? "after" : "other");
        this.formats = idx.shown.map(i => (idx.values.includes(i) || cols[i].roles?.afterComment ? cols[i].format : undefined));
        this.valueColumns = idx.shown
            .map((i, col) => ({ i, c: cols[i], col }))
            .filter(x => idx.values.includes(x.i))
            .map(x => ({ id: x.c.queryName ?? x.c.displayName, header: x.c.displayName, col: x.col }));
        const sortable = Visual.offeredValues(cols, this.groupList.map(g => g.group));
        this.sortableColumns = sortable.map(i => ({ id: cols[i].queryName ?? cols[i].displayName, header: cols[i].displayName }));
        let rows = dataView.table.rows;
        const customerOf = (row: powerbi.DataViewTableRow) => rowId(idx.keys.map(i => keyText(row[i] as PrimitiveValue)));
        const detailsOf = (row: powerbi.DataViewTableRow) => idx.details.length
            ? idx.details.map(i => ({ label: cols[i].displayName, value: Visual.amount(row[i] as PrimitiveValue) }))
            : undefined;
        // Period field: every customer x month comes in; the table shows the newest month
        this.monthly = new Map();
        this.daily = new Map();
        this.hasDailyField = idx.daily >= 0;
        const dailyLabels = idx.details.map(i => cols[i].displayName);
        const allRows = rows;
        let months: Array<number | null> = [];
        // v1.45.3: without the month picker (Format › Toolbar, off by default) the newest month with values
        const chosen = this.settings.toolbarCard.showPeriod.value ? this.chosenPeriod : null;
        if (idx.period >= 0) {
            months = rows.map(r => periodKey(Visual.cell(r[idx.period])));
            this.periods = Array.from(new Set(months.filter((m): m is number => m !== null))).sort((a, b) => a - b);
            this.selectedPeriod = pickPeriod(this.periods, chosen);
            rows.forEach((r, i) => {
                const m = months[i];
                if (m === null) return;
                const k = customerOf(r);
                const map = this.monthly.get(k) ?? new Map<number, MonthValue>();
                map.set(m, {
                    amount: idx.amount >= 0 ? Visual.amount(r[idx.amount] as PrimitiveValue) : null,
                    details: detailsOf(r) ?? [],
                    date: idx.statusDate >= 0 ? toDate(r[idx.statusDate]) : null
                });
                this.monthly.set(k, map);
                if (idx.daily >= 0) {
                    const days = this.daily.get(k) ?? new Map<string, MonthValue>();
                    parseDaily(r[idx.daily], dailyLabels).forEach((v, iso) => days.set(iso, v));
                    this.daily.set(k, days);
                }
            });
            // v1.29: months without any numbers (e.g. Dec 26 while Nov is the newest with values) are left out of the picker
            const filled = new Set<number>();
            this.monthly.forEach(map => map.forEach((v, m) => {
                if ((v.amount ?? 0) !== 0 || v.details.some(d => (d.value ?? 0) !== 0)) filled.add(m);
            }));
            this.filledPeriods = this.periods.filter(m => filled.has(m));
            this.selectedPeriod = pickPeriod(this.filledPeriods.length ? this.filledPeriods : this.periods, chosen);
            rows = rows.filter((_, i) => months[i] === this.selectedPeriod);
        } else {
            this.periods = [];
            this.selectedPeriod = null;
        }
        const rank = Visual.rankColumn(cols, dataView.metadata?.objects?.table?.sortColumn, sortable, idx.amount);
        if (rank >= 0) rows = topN(rows, this.settings.tableCard.topN.value, r => Visual.amount(r[rank] as PrimitiveValue), this.settings.tableCard.topNBySize.value);
        this.hasHistoryField = idx.history >= 0;
        this.hasRevisionsField = idx.revisions >= 0;
        this.snapshotHeader = idx.amount >= 0 ? cols[idx.amount].displayName : "";
        this.readStatusDate(rows, idx.statusDate);
        const monthOfRows = this.selectedPeriod ?? this.statusMonth;
        let rowMonths: Array<number | null> = rows.map(() => monthOfRows);
        // Month view: one customer, a row per month
        const drill = this.drillRows(allRows, months, customerOf, idx);
        if (drill) {
            rows = drill.rows;
            rowMonths = drill.months;
        } else {
            this.drillCustomer = null;
        }
        // Month and Date columns (v1.17.1): in the month view, and in the main view for the month shown (status as of)
        const withMonth = drill !== null || monthOfRows !== null;
        const dated = withMonth && idx.statusDate >= 0;
        this.drillMonthCol = drill ? idx.labelCount : -1;
        if (withMonth) {
            const at = idx.labelCount;
            this.columns.splice(at, 0, { header: "Month", numeric: false });
            this.columnRoles.splice(at, 0, "month");
            this.formats.splice(at, 0, undefined);
            if (dated) {
                // Date (the status date saved with the comment) right after Month
                this.columns.splice(at + 1, 0, { header: "Reporting Date", numeric: false });
                this.columnRoles.splice(at + 1, 0, "date");
                this.formats.splice(at + 1, 0, undefined);
            }
            const added = dated ? 2 : 1;
            this.valueColumns.forEach(v => { if (v.col >= at) v.col += added; });
        }
        this.applyColumnFlags();
        const today = new Date();
        const thisMonth = monthKey(today);
        // The month view's date: the last day of the month, today for this month
        const defaultDate = (m: number) => m === thisMonth ? isoDate(today) : isoDate(new Date(Math.floor(m / 100), m % 100, 0));
        const source: SourceRow[] = rows.map((row, n) => {
            const m = rowMonths[n];
            const keys = [...(m !== null ? [String(m)] : []), ...idx.keys.map(i => keyText(row[i] as PrimitiveValue))];
            // An earlier month picked top right gets that month's last day, like in the month view
            const date = idx.statusDate < 0 ? undefined : m !== null && (drill || m !== this.statusMonth) ? defaultDate(m) : this.statusIso;
            const cells = idx.shown.map(i => this.cellText(Visual.cell(row[i]), cols[i]));
            const sort = idx.shown.map(i => Visual.sortValue(Visual.cell(row[i])));
            const raw = idx.shown.map(i => (Visual.isBlank(row[i]) ? null : Visual.cell(row[i]) as RawValue));
            if (withMonth) {
                cells.splice(idx.labelCount, 0, m !== null ? shortMonth(m) : "");
                sort.splice(idx.labelCount, 0, m);
                raw.splice(idx.labelCount, 0, m !== null ? shortMonth(m) : null);
                if (dated) {
                    const shown = date ? date.split("-").reverse().join(".") : "";
                    cells.splice(idx.labelCount + 1, 0, shown);
                    sort.splice(idx.labelCount + 1, 0, date ?? null);
                    raw.splice(idx.labelCount + 1, 0, shown || null);
                }
            }
            return {
                keys, cells, sort, raw,
                category: idx.category >= 0 ? Visual.text(row[idx.category]) : null,
                comment: Visual.text(row[idx.comment]),
                amount: idx.amount >= 0 ? Visual.amount(row[idx.amount] as PrimitiveValue) : undefined,
                snapshotDate: date,
                details: detailsOf(row)
            };
        });
        this.historyRows = new Map(source.map((r, i) => [rowId(r.keys), {
            label: r.cells.slice(0, idx.labelCount).join(" · "),
            value: idx.history >= 0 ? rows[i][idx.history] : null,
            revisions: idx.revisions >= 0 ? rows[i][idx.revisions] : null,
            customer: customerOf(rows[i])
        }]));
        // The open history follows the customer to the chosen month
        if (this.historyCustomer !== null) {
            const mine = (i: number) => customerOf(rows[i]) === this.historyCustomer;
            const exact = source.findIndex((_, i) => mine(i) && rowMonths[i] === monthOfRows);
            const hit = exact >= 0 ? exact : source.findIndex((_, i) => mine(i));
            if (hit >= 0) this.historyId = rowId(source[hit].keys);
        }
        const overlaid = applySaved(source, this.saved);
        this.noteStale(overlaid);
        this.user = idx.user >= 0 ? rows.map(r => Visual.text(r[idx.user])).find(Boolean) ?? null : null;

        const fresh = new AssessmentModel(source);
        const prev = this.model;
        if (prev) fresh.carryEditsFrom(prev, new Set(this.conflicts.keys()));
        // Conflict marks stay until the next save; drop marks for rows that are gone
        this.conflicts.forEach((_, id) => { if (!fresh.row(id)) this.conflicts.delete(id); });
        this.model = fresh;
        this.showMessage(fresh.isEmpty ? "No data for the current filter." : "");
    }

    /**
     * The month view's rows: the customer's rows of the rolling 14 months, and a row (no values yet) for
     * every month without one, up to this month (in Dec 2026 with Nov 2026 shown: Dec 2026 too).
     * Null when the view is off, or the customer is not in the data.
     */
    private drillRows(all: powerbi.DataViewTableRow[], months: Array<number | null>,
        customerOf: (r: powerbi.DataViewTableRow) => string, idx: ColumnIndex): { rows: powerbi.DataViewTableRow[]; months: number[] } | null {
        if (this.drillCustomer === null || this.selectedPeriod === null) return null;
        const span = yearWindow(this.selectedPeriod);
        const byMonth = new Map<number, powerbi.DataViewTableRow>();
        all.forEach((r, i) => {
            const m = months[i];
            if (m !== null && m >= span.from && m <= span.current && !byMonth.has(m) && customerOf(r) === this.drillCustomer) byMonth.set(m, r);
        });
        if (byMonth.size === 0) return null;
        const template = byMonth.get(span.current) ?? Array.from(byMonth.values())[0];
        // A month without data keeps the customer's columns (and the customer's history), nothing else
        const keep = new Set([...idx.shown.slice(0, idx.labelCount), ...idx.keys, idx.history, idx.revisions]);
        const blank = template.map((v, i) => keep.has(i) ? v : null);
        // v1.30: up to the chosen month (no empty months after it)
        const last = span.current;
        for (let m = span.from; m <= last; m = addMonths(m, 1)) if (!byMonth.has(m)) byMonth.set(m, blank);
        const list = Array.from(byMonth.keys()).sort((a, b) => b - a);
        return { rows: list.map(m => byMonth.get(m)), months: list };
    }

    /** ▾ by a customer: the table shows that customer's months; ▴ goes back to every customer. */
    private toggleDrill(id: string): void {
        const customer = this.historyRows.get(id)?.customer ?? null;
        this.drillCustomer = this.drillCustomer === null ? customer : null;
        // v1.32: expanding a customer puts Compare and Comment history away (▴ at the bottom)
        if (this.drillCustomer !== null) {
            this.panelsBeforeDrill = this.showPanels;
            this.showPanels = false;
            this.yearOpen = false;
            this.compareListOpen = false;
        } else {
            this.showPanels = this.panelsBeforeDrill;
        }
        // ▾ also opens the customer's Comment history (v1.17.2); it stays open on ▴
        if (this.drillCustomer !== null && this.historyEnabled() && this.historyCustomer !== customer) {
            this.historyCustomer = customer;
            this.openRevMonths.clear();
            this.yearOpen = false;
            this.openQuarters.clear();
        }
        this.loadData(this.lastDataView);
        this.render();
    }

    /**
     * "Sorter etter" lists the value columns of the current data, so the
     * dropdown items are set here; the saved choice is matched by queryName.
     */
    private fillSortItems(dataView: DataView | undefined): void {
        const slice = this.settings.tableCard.sortColumn;
        const none = slice.items[0];
        const items = [none, ...this.sortableColumns.map(v => ({ value: v.id, displayName: v.header }))];
        slice.items = items;
        const saved = dataView?.metadata?.objects?.table?.sortColumn;
        slice.value = items.find(i => i.value === saved) ?? none;
    }

    /** The default sort from the format pane, as a column index among the visible columns. */
    private defaultSort(): { col: number; dir: 1 | -1 } | null {
        const t = this.settings.tableCard;
        const id = t.sortColumn.value?.value;
        if (id === undefined || id === SORT_NONE) return null;
        const v = this.valueColumns.find(c => c.id === id);
        return v ? { col: v.col, dir: t.sortDirection.value?.value === "asc" ? 1 : -1 } : null;
    }

    /**
     * Reports saved with v1.2 or older keep a refresh filter with a control
     * character, and publishing them fails ("Illegal xml character"). Replace
     * it with a clean filter, so saving the report again fixes the file.
     */
    private replaceOldFilter(options: VisualUpdateOptions, dataView: DataView | undefined): void {
        if (this.filterChecked || this.keyColumns.length === 0) return;
        this.filterChecked = true;
        // v1.44.2: a saved basic filter ("values") is a Compare date/customer filter; cleared or replaced once
        this.staleCompare = /"values"\s*:\s*\[/.test(JSON.stringify(options.jsonFilters ?? []));
        const saved = JSON.stringify(options.jsonFilters ?? []) + JSON.stringify(dataView?.metadata?.objects?.general ?? {});
        if (hasIllegalXml(saved)) this.refreshData(false);
    }

    private static readonly STALE_NOTE = "The report data is not updated yet – showing saved values.";

    /**
     * After a save: remembers whether the report still shows old values for the
     * saved rows. When fresh data arrives, a "not updated" note is removed again.
     */
    private noteStale(overlaid: number): void {
        if (!this.checkAfterSave) return;
        this.staleRows = overlaid;
        if (overlaid > 0) return;
        this.checkAfterSave = false;
        if (this.staleTimer !== null) {
            clearTimeout(this.staleTimer);
            this.staleTimer = null;
        }
        if (this.statusEl.textContent?.endsWith(Visual.STALE_NOTE)) this.setStatus(this.savedStatus);
    }

    /** Hidden key columns and After comment columns. */
    private applyColumnFlags(): void {
        const showKeys = this.settings?.tableCard.showKeyColumns.value ?? true;
        this.columns.forEach((c, i) => {
            const role = this.columnRoles[i];
            c.hidden = role === "key" && !showKeys;
            c.detail = false;
            c.after = role === "after";
            c.label = role === "key" || role === "info";
            c.month = role === "month";
        });
    }

    /** v1.34: where a value goes in the tables: age buckets, Gross WIP, other values, Net On Account. */
    private static valueRank(name: string): number {
        if (Visual.isBucket(name)) return 0;
        if (/gross|brutto/i.test(name)) return 1;
        if (Visual.isNet(name)) return 3;
        return 2;
    }

    /** An age bucket by its name ("0-30 Days", "91+"). */
    private static isBucket(label: string): boolean {
        return /\d+\s*(-|–|\+)/.test(label);
    }

    /** v1.35: opens the month list under the button (the chosen month in view), or closes it. */
    private togglePeriodMenu(open: boolean): void {
        this.periodMenu.hidden = !open;
        this.periodEl.setAttribute("aria-expanded", String(open));
        if (!open) return;
        const on = this.periodMenu.querySelector<HTMLElement>(".at-period-item.on");
        if (on) {
            this.periodMenu.scrollTop = Math.max(0, on.offsetTop - 40);
            on.focus();
        }
    }

    /** v1.23: a month picked top right; unsaved changes must be saved or discarded first. */
    private choosePeriod(month: number): void {
        this.togglePeriodMenu(false);
        if (this.model?.changeCount) {
            this.setStatus("Save or discard your changes before you change the month.", true);
            return;
        }
        this.chosenPeriod = month;
        this.loadData(this.lastDataView);
        this.render();
    }

    /** The month picker lists the months in the data, newest first; the Selected / All switch shows when there are buckets to leave out. */
    private applyTopControls(): void {
        const list = (this.filledPeriods.length ? this.filledPeriods : this.periods).slice().sort((a, b) => b - a);
        const key = list.join(",");
        const name = (m: number) => `${MONTH_NAMES[m % 100 - 1]} ${Math.floor(m / 100)}`;
        if (this.periodMenu.dataset.list !== key) {
            this.periodMenu.dataset.list = key;
            this.periodMenu.replaceChildren(...list.map(m => {
                const o = document.createElement("button");
                o.type = "button";
                o.className = "at-period-item";
                o.setAttribute("role", "option");
                o.dataset.month = String(m);
                o.textContent = name(m);
                o.addEventListener("click", () => {
                    if (m === this.selectedPeriod) this.togglePeriodMenu(false);
                    else this.choosePeriod(m);
                });
                return o;
            }));
        }
        this.periodWrap.style.display = list.length && this.settings.toolbarCard.showPeriod.value ? "" : "none";
        this.periodEl.textContent = `${this.selectedPeriod !== null ? name(this.selectedPeriod) : ""} \u25BE`;
        for (const o of Array.from(this.periodMenu.children) as HTMLElement[]) {
            const on = o.dataset.month === String(this.selectedPeriod);
            o.classList.toggle("on", on);
            o.setAttribute("aria-selected", String(on));
        }
        this.periodEl.disabled = this.drillCustomer !== null;
        if (this.periodEl.disabled) this.togglePeriodMenu(false);
        this.periodEl.title = this.drillCustomer !== null ? "Close the customer's months (▴) to change the month" : "Month shown";
        this.applyPull();
        this.applyGroupButtons();
    }

    /** v1.45: ▴ at the bottom while Compare and Comment history are away (not in a customer's months). */
    private applyPull(): void {
        const open = this.showPanels && this.historyId !== null;
        this.panelsEl.style.display = !open && this.historyEnabled() && this.drillCustomer === null && !!this.model && !this.model.isEmpty ? "" : "none";
    }

    /** v1.45: a button per value group offered, in position order; none with one group. */
    private applyGroupButtons(): void {
        const key = this.groupList.map(g => `${g.group}:${g.name}`).join("|");
        if (this.viewEl.dataset.groups !== key) {
            this.viewEl.dataset.groups = key;
            this.viewEl.replaceChildren(...this.groupList.map(g => {
                const b = document.createElement("button");
                b.type = "button";
                b.dataset.group = String(g.group);
                b.textContent = g.name;
                b.addEventListener("click", () => {
                    if (this.activeGroup === g.group) return;
                    this.activeGroup = g.group;
                    this.loadData(this.lastDataView);
                    this.render();
                });
                return b;
            }));
        }
        this.viewEl.style.display = this.groupList.length > 1 ? "" : "none";
        this.viewEl.querySelectorAll<HTMLButtonElement>("button").forEach(b => {
            const on = b.dataset.group === String(this.activeGroup);
            b.classList.toggle("on", on);
            b.setAttribute("aria-pressed", String(on));
        });
    }

    /** Column positions by role, in the order of the fields in the wells. */
    private static byRole(cols: DataViewMetadataColumn[], role: string): number[] {
        return cols
            .map((c, i) => ({ c, i }))
            .filter(x => x.c.roles?.[role])
            .sort((a, b) => Visual.roleIndex(a.c, role) - Visual.roleIndex(b.c, role))
            .map(x => x.i);
    }

    /** v1.45: the measures of the groups offered, each once, in button order. */
    private static offeredValues(cols: DataViewMetadataColumn[], groups: number[]): number[] {
        return Array.from(new Set(groups.flatMap(g => Visual.byRole(cols, `valueGroup${g}`))));
    }

    /**
     * Column positions; the value columns are those of the open group (v1.45). Value group 1 is the snapshot:
     * its first measure is the amount and the rest the details (saved with the comment, the history and
     * Compare, and the order of the Daily values): age buckets (youngest first), Gross, the rest, Net On Account.
     */
    private static indexColumns(cols: DataViewMetadataColumn[], active: number | null): ColumnIndex {
        const byRole = (role: string) => Visual.byRole(cols, role);
        const statusDate = byRole("statusDate")[0] ?? -1;
        // With Statusdato the month is the first key, so at most two key fields
        const keys = byRole("key").slice(0, statusDate >= 0 ? 2 : 3);
        const info = byRole("details");
        const values = active !== null ? byRole(`valueGroup${active}`) : [];
        const afterComment = byRole("afterComment");
        const snapshot = byRole("valueGroup1");
        const amount = snapshot[0] ?? -1;
        const lower = (i: number) => Number(/(\d+)/.exec(cols[i].displayName)?.[1] ?? 0);
        const details = snapshot.slice(1)
            .map((i, n) => ({ i, n, r: Visual.valueRank(cols[i].displayName) }))
            .sort((a, b) => a.r - b.r || (a.r === 0 ? lower(a.i) - lower(b.i) : 0) || a.n - b.n)
            .map(x => x.i);
        return {
            keys,
            shown: [...keys, ...info, ...values, ...afterComment],
            values,
            afterComment,
            amount,
            details,
            category: byRole("category")[0] ?? -1,
            comment: byRole("comment")[0],
            user: byRole("user")[0] ?? -1,
            statusDate,
            history: byRole("history")[0] ?? -1,
            revisions: byRole("revisions")[0] ?? -1,
            daily: byRole("dailyValues")[0] ?? -1,
            period: byRole("period")[0] ?? -1,
            labelCount: keys.length + info.length
        };
    }

    /** Top N ranks by the Sort by column (matched by queryName), else the amount (first measure of Value group 1); -1 when none. */
    private static rankColumn(cols: DataViewMetadataColumn[], sortId: unknown, offered: number[], amount: number): number {
        return offered.find(i => (cols[i].queryName ?? cols[i].displayName) === sortId) ?? amount;
    }

    /** Reads the Statusdato measure (same value on every row) and shows it in the toolbar. */
    private readStatusDate(rows: powerbi.DataViewTableRow[], col: number): void {
        this.badgeEl.classList.remove("error");
        if (col < 0) {
            this.statusMonth = null;
            this.statusIso = null;
            this.statusMissing = false;
            this.badgeEl.textContent = "";
            return;
        }
        const date = rows.map(r => toDate(r[col])).find(Boolean) ?? null;
        this.statusMonth = date ? monthKey(date) : null;
        this.statusIso = date ? isoDate(date) : null;
        this.statusMissing = !date && rows.length > 0;
        this.badgeEl.textContent = date ? statusText(date) : this.statusMissing ? "Status date missing" : "";
        this.badgeEl.classList.toggle("error", this.statusMissing);
    }

    /** Position of the field in its well (rolesIndex is set at runtime but missing from the API typings). */
    private static roleIndex(c: DataViewMetadataColumn, role: string): number {
        return (c as DataViewMetadataColumn & { rolesIndex?: Record<string, number[]> }).rolesIndex?.[role]?.[0] ?? 0;
    }

    /** Key and info columns are shown as-is (no thousand separators on e.g. years); measures use their format string. */
    private cellText(v: PrimitiveValue, col: DataViewMetadataColumn): string {
        if (col.roles?.key || col.roles?.details) {
            if (Visual.isBlank(v)) return "(Blank)";
            return v instanceof Date ? this.format.format(v) : String(v);
        }
        return this.format.format(v, col.format);
    }

    private static isNumeric(c: DataViewMetadataColumn): boolean {
        return !!(c.type?.numeric || c.type?.integer) && !c.roles?.key && !c.roles?.details;
    }

    /** A visible cell value: ISO date/time text from a measure becomes a Date (see parseIsoDateTime). */
    private static cell(v: PrimitiveValue): PrimitiveValue {
        return parseIsoDateTime(v) ?? v;
    }

    private static isBlank(v: PrimitiveValue): boolean {
        return v === null || v === undefined || v === "";
    }

    private static text(v: PrimitiveValue): string | null {
        return Visual.isBlank(v) ? null : String(v);
    }

    /** Snapshot amount: a finite number, else null (blank or non-numeric). */
    private static amount(v: PrimitiveValue): number | null {
        const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
        return Number.isFinite(n) ? n : null;
    }

    private static sortValue(v: PrimitiveValue): string | number | null {
        if (Visual.isBlank(v)) return null;
        if (v instanceof Date) return v.getTime();
        if (typeof v === "number") return v;
        if (typeof v === "boolean") return v ? 1 : 0;
        return String(v);
    }

    // ── Editing ─────────────────────────────────────────────────────────────

    private edit(id: string, change: () => void): void {
        if (!this.model) return;
        change();
        this.table.refreshRow(id);
        this.setStatus("");
        this.updateButtons();
    }

    private discard(): void {
        if (!this.model || this.model.changeCount === 0) return;
        this.model.discard();
        this.conflicts.clear();
        this.setStatus("Changes discarded.");
        this.render();
    }

    // ── Save / export ───────────────────────────────────────────────────────

    private async save(): Promise<void> {
        const model = this.model;
        if (!model || this.saving) return;
        if (model.changeCount === 0) {
            this.setStatus("Nothing to save.");
            return;
        }
        const wb = this.settings.writeBackCard;
        const endpoint = wb.endpoint.value.trim();
        const context = wb.context.value.trim();
        const endpointError = validateEndpoint(endpoint);
        if (endpointError || !context) {
            this.setStatus(endpointError ?? "Set Context under Format › Write-back.", true);
            return;
        }

        if (this.statusMissing) {
            this.setStatus("Status date missing – pick a date in the report before saving.", true);
            return;
        }

        // Reuse the batch id after a timeout so a save that did reach the database is not applied twice
        const snapshot = model.snapshot();
        if (this.pendingBatch?.snapshot !== snapshot) this.pendingBatch = { id: crypto.randomUUID(), snapshot };
        const payload = model.buildPayload(this.pendingBatch.id, context, this.user);

        this.saving = true;
        this.setStatus("Saving…");
        this.updateButtons();
        try {
            const result = await saveAssessments(endpoint, wb.functionKey.value.trim(), payload);
            this.pendingBatch = null;
            if (result.status === "conflict") {
                this.markConflicts(result.conflicts);
                // Re-query so the table shows the other user's values; unsaved edits are carried over
                this.refreshData(false);
                return;
            }
            for (const r of payload.rows) {
                this.saved.set(rowId(r.keys), {
                    category: r.category, comment: r.comment,
                    originalCategory: r.originalCategory, originalComment: r.originalComment
                });
            }
            if (this.model === model) model.markSaved();
            this.conflicts.clear();
            const time = clockText(new Date(result.savedAt));
            this.setStatus(result.status === "duplicate"
                ? `Already saved (${time}).`
                : `Saved ${time}: ${result.inserted} new, ${result.updated} changed, ${result.deleted} removed.`);
            if (wb.refreshAfterSave.value) {
                this.savedStatus = this.statusEl.textContent ?? "";
                this.checkAfterSave = true;
                this.staleRows = payload.rows.length;   // behind until fresh data shows otherwise
                if (this.staleTimer !== null) clearTimeout(this.staleTimer);
                // Power BI can send the old data once before the fresh data: judge after a few seconds
                this.staleTimer = window.setTimeout(() => {
                    this.staleTimer = null;
                    if (this.checkAfterSave && this.staleRows > 0 && this.statusEl.textContent === this.savedStatus) {
                        this.setStatus(`${this.savedStatus} ${Visual.STALE_NOTE}`.trim());
                    }
                }, 6000);
                this.refreshData(false);
            }
        } catch (err) {
            if (!(err instanceof NetworkError)) this.pendingBatch = null;
            this.setStatus((err as Error).message, true);
        } finally {
            this.saving = false;
            this.render();
        }
    }

    /**
     * Asks Power BI for fresh data. refreshHostData() alone does nothing for a
     * visual that is not allow-listed by Microsoft, and the same query is
     * answered from cache, so a self filter that keeps every row but differs
     * each time makes the query new (see refresh.ts).
     * `report` = show progress and a hint if no data arrives (refresh button).
     */
    private refreshData(report: boolean): void {
        const filter = buildRefreshFilter(this.keyColumns, ++this.refreshCounter);
        try {
            this.host.refreshHostData?.();
        } catch {
            // restricted API; the filter below does the work
        }
        if (filter) {
            this.refreshFilter = filter;
            this.applySelfFilters();
        }
        if (this.refreshWait) clearTimeout(this.refreshWait.timer);
        if (report) this.setStatus("Loading data…");
        this.refreshWait = {
            report,
            timer: window.setTimeout(() => {
                const wait = this.refreshWait;
                this.refreshWait = null;
                if (wait?.report) {
                    this.setStatus("Could not get new data automatically. Click Refresh in Power BI.", true);
                }
            }, 10000)
        };
    }

    /** v1.43: the refresh filter and the Compare dates filter on the visual itself, together. */
    private applySelfFilters(clear = false): void {
        const filters = [this.refreshFilter, this.dateFilter, this.customerFilter].filter(f => f !== null);
        if (!filters.length) {
            // v1.44.2: no filters left: remove the saved ones (otherwise an old Compare customer keeps filtering)
            if (clear) this.host.applyJsonFilter(null as unknown as powerbi.IFilter, "general", "selfFilter", powerbi.FilterAction.remove);
            return;
        }
        if (!this.selfFilterEnabled) {
            this.selfFilterEnabled = true;
            this.host.persistProperties({ merge: [{ objectName: "general", selector: null, properties: { selfFilterEnabled: true } }] });
        }
        const json = (filters.length === 1 ? filters[0] : filters) as unknown as powerbi.IFilter;
        this.host.applyJsonFilter(json, "general", "selfFilter", powerbi.FilterAction.merge);
    }

    /**
     * v1.43: with Format › History › Compare date column (e.g. CompareDato[DatoNr]) the visual filters
     * that column to the compared dates, so [Dagsverdier] only computes those days. Only when they change.
     */
    private syncCompareFilter(): void {
        const h = this.settings.historyCard;
        // v1.44.1: nothing without the Daily values field (the filters are only for [Dagsverdier])
        const filter = this.hasDailyField ? buildDateFilter(h.compareDateColumn.value, this.compareList()) : null;
        // v1.44: and the customer shown in Compare (its first key), so only that customer is computed
        const shown = this.compareEl.style.display !== "none" && this.compareCtx ? this.compareCtx.customer.split("\u001f")[0] : null;
        const k = this.keyColumns[0]?.type;
        const customer = filter ? buildKeyFilter(h.compareCustomerColumn.value, shown, !!(k?.numeric || k?.integer)) : null;
        const key = filter ? JSON.stringify([filter, customer]) : "";
        if (key === this.dateFilterKey && !this.staleCompare) return;
        this.staleCompare = false;
        this.dateFilterKey = key;
        this.dateFilter = filter;
        this.customerFilter = customer;
        this.applySelfFilters(true);
    }

    /** Called when new data arrives: ends a pending refresh. */
    private noteRefreshed(): void {
        const wait = this.refreshWait;
        if (!wait) return;
        clearTimeout(wait.timer);
        this.refreshWait = null;
        if (wait.report) this.setStatus(`Updated ${clockText(new Date())}.`);
    }

    /**
     * Settings button: the connection test is for the report owner, behind a
     * password. This only hides it from ordinary users; the password is in the
     * visual's code, so it is not a security control.
     */
    private openAdmin(): void {
        if (this.adminUnlocked) {
            void this.testConnection();
            return;
        }
        const el = this.diagEl;
        if (el.style.display !== "none" && el.querySelector(".at-admin")) {
            el.style.display = "none";
            return;
        }
        el.replaceChildren();
        el.classList.remove("ok");
        el.classList.add("admin");
        el.style.display = "";
        const form = document.createElement("form");
        form.className = "at-admin";
        const label = document.createElement("label");
        label.textContent = "Password for the connection test: ";
        const pw = document.createElement("input");
        pw.type = "password";
        pw.autocomplete = "off";
        pw.setAttribute("aria-label", "Passord");
        label.appendChild(pw);
        const start = document.createElement("button");
        start.type = "submit";
        start.className = "at-admin-start";
        start.textContent = "Start test";
        const cancel = document.createElement("button");
        cancel.type = "button";
        cancel.className = "at-diag-close";
        cancel.textContent = "✕";
        cancel.title = "Close";
        cancel.setAttribute("aria-label", "Close");
        cancel.addEventListener("click", () => { el.style.display = "none"; });
        const msg = document.createElement("span");
        msg.className = "at-admin-msg";
        form.append(label, start, msg, cancel);
        form.addEventListener("submit", e => {
            e.preventDefault();
            if (pw.value === ADMIN_PASSWORD) {
                this.adminUnlocked = true;
                void this.testConnection();
            } else {
                msg.textContent = "Wrong password.";
                pw.select();
            }
        });
        el.appendChild(form);
        pw.focus();
    }

    /** Runs the step-by-step connection test and shows the result above the table. */
    private async testConnection(): Promise<void> {
        if (this.testing) return;
        const wb = this.settings.writeBackCard;
        this.testing = true;
        this.showDiag(null);
        try {
            const result = await diagnose(wb.endpoint.value.trim(), wb.functionKey.value.trim(), {
                fetch: (input, init) => fetch(input, init),
                webAccess: async url => {
                    const service = this.host.webAccessService;
                    if (!service?.webAccessStatus) return "Unknown";
                    return WEB_ACCESS[await service.webAccessStatus(url)] ?? "Unknown";
                }
            });
            this.showDiag(result);
        } finally {
            this.testing = false;
        }
    }

    private showDiag(result: DiagResult | null): void {
        const el = this.diagEl;
        el.replaceChildren();
        el.style.display = "";
        el.classList.toggle("ok", !!result?.ok);
        el.classList.remove("admin");

        const head = document.createElement("div");
        head.className = "at-diag-head";
        const title = document.createElement("strong");
        title.textContent = result ? (result.ok ? "Connection test: OK" : "Connection test: failed") : "Testing the connection…";
        const close = document.createElement("button");
        close.className = "at-diag-close";
        close.textContent = "✕";
        close.title = "Close";
        close.setAttribute("aria-label", "Close connection test");
        close.addEventListener("click", () => { el.style.display = "none"; });
        head.append(title, close);
        el.appendChild(head);
        if (!result) return;

        const icon = { ok: "✔", fail: "✖", warn: "!", skip: "–" };
        const list = document.createElement("ol");
        for (const s of result.steps) {
            const li = document.createElement("li");
            li.className = `step-${s.status}`;
            const mark = document.createElement("span");
            mark.className = "mark";
            mark.textContent = icon[s.status];
            const name = document.createElement("b");
            name.textContent = s.name + ": ";
            li.append(mark, name, document.createTextNode(s.detail));
            list.appendChild(li);
        }
        el.appendChild(list);
        const conclusion = document.createElement("div");
        conclusion.className = "at-diag-conclusion";
        conclusion.textContent = result.conclusion;
        el.appendChild(conclusion);
    }

    private markConflicts(conflicts: Conflict[]): void {
        this.conflicts.clear();
        for (const c of conflicts) {
            const when = c.modifiedAt ? dateTimeText(new Date(c.modifiedAt)) : "";
            const now = [c.category ?? "(no category)", c.comment ? `«${c.comment}»` : ""].filter(Boolean).join(" – ");
            this.conflicts.set(rowId(c.keys),
                `Changed by ${c.modifiedBy ?? "someone else"}${when ? " " + when : ""}. Now saved: ${c.category === null && !c.comment ? "(empty)" : now}. `
                + "Save again to overwrite.");
        }
        const who = Array.from(new Set(conflicts.map(c => c.modifiedBy).filter(Boolean))).join(", ");
        this.setStatus(`Not saved: ${conflicts.length} row(s) were changed by ${who || "someone else"}. `
            + "They are marked red; check them and save again to overwrite.", true);
    }

    /** Exports the rows currently shown (search/filter/sort applied), including unsaved edits. */
    private async exportXlsx(): Promise<void> {
        const model = this.model;
        if (!model) return;
        const t = this.settings.tableCard;
        const rows = this.table.visibleRows();
        const wb = buildWorkbook({
            sheetName: t.title.value || this.settings.writeBackCard.context.value || "Assessments",
            columns: this.columns.map((c, i) => ({ c, i })).filter(x => !x.c.after).map(({ c, i }) => ({ header: c.header, format: this.formats[i] })),
            trailing: this.columns.map((c, i) => ({ c, i })).filter(x => x.c.after).map(({ c, i }) => ({ header: c.header, format: this.formats[i] })),
            categoryHeader: t.categoryHeader.value || "Category",
            commentHeader: t.commentHeader.value || "Comment",
            categories: parseCategories(t.categories.value),
            colorCategories: t.colorCategories.value,
            showCategory: t.showCategory.value,
            previousHeader: model.rows.some(r => r.previous) ? "Previous comment" : undefined,
            rows: rows.map(r => ({
                values: (r.raw ?? r.cells).filter((_, i) => !this.columns[i]?.after),
                trailing: (r.raw ?? r.cells).filter((_, i) => this.columns[i]?.after),
                category: model.category(r.id),
                comment: model.comment(r.id),
                previous: r.previous?.text ?? null,
                dirty: model.isDirty(r.id)
            }))
        });
        const base = (this.settings.writeBackCard.context.value.trim() || "Assessments").replace(/[\\/:*?"<>|]+/g, "_");
        const fileName = `${base}_${new Date().toISOString().slice(0, 10)}.xlsx`;
        const note = model.changeCount > 0 ? " The file contains unsaved changes (yellow)." : "";

        try {
            const status = await this.host.downloadService.exportStatus();
            if (status === powerbi.PrivilegeStatus.Allowed) {
                const ok = await this.host.downloadService.exportVisualsContent(workbookBase64(wb), fileName, "xlsx", "Assessments");
                if (ok) {
                    this.setStatus(`Exported ${rows.length} rows to ${fileName}.${note}`);
                    return;
                }
            }
        } catch {
            // fall back to a download link below
        }
        // Export blocked (tenant setting / environment): offer a plain link - a user click on it is allowed in the sandbox
        this.showDownloadLink(workbookBlob(wb), fileName, note);
    }

    private showDownloadLink(blob: Blob, fileName: string, note: string): void {
        this.statusEl.replaceChildren();
        this.statusEl.classList.remove("error");
        delete this.statusEl.dataset.auto;
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = fileName;
        a.textContent = `Download ${fileName}`;
        a.className = "at-link";
        a.addEventListener("click", () => setTimeout(() => this.setStatus(`Downloaded ${fileName}.${note}`), 0));
        this.statusEl.append("Power BI export is not available here: ", a);
        this.statusEl.title = "Right-click and choose «Save link as…» if clicking does not download the file.";
    }

    // ── UI ──────────────────────────────────────────────────────────────────

    private render(): void {
        this.applyToolbar();
        this.applyTopControls();
        this.table.setSelected(this.historyId);
        const t = this.settings.tableCard;
        const categories = parseCategories(t.categories.value);
        this.updateFilterOptions(categories);
        this.filterEl.style.display = t.showCategory.value ? "" : "none";
        if (!t.showCategory.value && this.filterEl.value !== FILTER_ALL) {
            this.filterEl.value = FILTER_ALL;
            this.table.setCategoryFilter(FILTER_ALL);
        }
        this.applyColumnFlags();
        const show = !!this.model && !this.model.isEmpty;
        this.table.element.style.display = show ? "" : "none";
        if (show) {
            this.table.render(this.model, {
                columns: this.columns,
                categories,
                categoryHeader: t.categoryHeader.value,
                commentHeader: t.commentHeader.value,
                colorCategories: t.colorCategories.value,
                showCategory: t.showCategory.value,
                statusMonth: this.statusMonth,
                fontSize: Math.min(Math.max(t.fontSize.value, 8), 24),
                conflicts: this.conflicts,
                // The month view: newest month first
                defaultSort: this.drillMonthCol >= 0 ? { col: this.drillMonthCol, dir: -1 } : this.defaultSort(),
                clickable: this.historyEnabled(),
                drill: this.selectedPeriod === null ? null : this.drillCustomer !== null ? "up" : "down"
            });
            // v1.28: Compare and Comment history open when a customer is clicked (no longer on the first row from the start)
        }
        this.renderHistory();
        this.updateButtons();
    }

    // ── History timeline ────────────────────────────────────────────────────

    private historyEnabled(): boolean {
        return this.settings.historyCard.show.value && this.hasHistoryField;
    }

    /** Click on a row: show its timeline; a second click on the same row closes it. */
    private toggleHistory(id: string | null): void {
        if (!this.historyEnabled()) return;
        this.historyId = id === null || this.historyId === id ? null : id;
        this.historyCustomer = this.historyId !== null ? this.historyRows.get(this.historyId)?.customer ?? null : null;
        this.openRevMonths.clear();
        this.yearOpen = false;
        this.openQuarters.clear();
        this.table.setSelected(this.historyId);
        // v1.45: closing the history (✕, or the same row again) puts the panels away; ▴ brings them back
        if (this.historyId === null) this.showPanels = false;
        this.renderHistory();
    }

    /** Draws the timeline for the selected row, and the year list when it is open. */
    private renderHistory(): void {
        this.yearData = null;
        this.renderTimeline();
        this.renderYear();
        this.applyPull();
        // v1.44: after the Compare box is drawn, so its customer is known
        this.syncCompareFilter();
    }

    /** Draws the timeline for the selected row from the current data (so it follows a save + refresh). */
    private renderTimeline(): void {
        const el = this.historyEl;
        this.compareEl.style.display = "none";
        this.compareEl.replaceChildren();
        const row = this.historyId !== null ? this.historyRows.get(this.historyId) : undefined;
        if (!row && this.historyId !== null) {
            this.historyId = null;
            this.historyCustomer = null;
            this.table.setSelected(null);
        }
        if (!this.historyEnabled() || !this.model || this.model.isEmpty || !this.showPanels) {
            el.style.display = "none";
            el.replaceChildren();
            return;
        }
        // v1.28: nothing until a customer is clicked (no hint box)
        if (!row) {
            el.replaceChildren();
            el.style.display = "none";
            return;
        }
        const h = this.settings.historyCard;
        // v1.45.3: earlier versions only with the Revisions field and the gear turned on (Format › History)
        const allRevisions = this.gearEnabled() ? parseRevisions(row.revisions) : new Map<number, Revision[]>();
        // With the Period field: always the rolling 14 months (Jan 2027: Dec 2025 - Jan 2027) with the report's
        // values (measures); one month more is read so the oldest month also gets its change
        const span = this.selectedPeriod !== null ? yearWindow(this.selectedPeriod) : null;
        const fill = span ? { ...span, from: addMonths(span.from, -1), values: this.monthly.get(row.customer) ?? new Map<number, MonthValue>() } : undefined;
        const buildAll = (hideRemoved: boolean) => fillReportDates(
            buildTimeline(parseHistory(row.value, 36), allRevisions, h.maxEntries.value, hideRemoved, fill), allRevisions);
        // The month before the window is read but not shown: it gives the oldest month its change and its
        // "month before" bar (v1.17.3)
        const hiddenBefore = (e: HistoryEntry) => !!span && !!e.noComment && e.month < span.from;
        // v1.30: no months after the month chosen top right (e.g. no Dec 26 when Nov 26 is chosen)
        const build = (hideRemoved: boolean) => buildAll(hideRemoved).filter(e => !hiddenBefore(e) && !e.future);
        // The timeline under the table never shows the history (cleared comments); only the year list does,
        // with "Show comment history"
        const entries = build(true);
        const label = h.amountLabel.value.trim() || this.snapshotHeader;
        if (span) {
            const yearEntries = this.hideRemoved ? entries : build(false);
            this.yearData = { who: row.label, from: span.from, to: span.current, label,
                entries: yearEntries.filter(e => e.month >= span.from && e.month <= span.current),
                revisions: this.hideRevisions ? new Map<number, Revision[]>() : allRevisions };
        }
        const byMonth = new Map<number, HistoryEntry>();
        const prevOf = (m: number) => byMonth.get(m % 100 === 1 ? m - 89 : m - 1);
        this.tipEl.style.display = "none";
        // Keep the horizontal position when the panel is redrawn for the same row (e.g. a month click)
        const oldTrack = el.querySelector<HTMLElement>(".at-history-track");
        const keepScroll = oldTrack && el.dataset.id === this.historyId ? oldTrack.scrollLeft : null;
        el.dataset.id = this.historyId;

        el.replaceChildren();
        el.style.display = "";
        const head = document.createElement("div");
        head.className = "at-history-head";
        const title = document.createElement("strong");
        title.textContent = "Comment history";
        const who = document.createElement("span");
        who.className = "at-history-row";
        who.textContent = row.label;
        // ‹ › page through the timeline when it is wider than the panel (shown only then)
        const arrows = document.createElement("span");
        arrows.className = "at-history-arrows";
        arrows.style.visibility = "hidden";
        const arrow = (text: string, label: string) => {
            const b = document.createElement("button");
            b.type = "button";
            b.className = "at-history-arrow";
            b.textContent = text;
            b.title = label;
            b.setAttribute("aria-label", label);
            arrows.appendChild(b);
            return b;
        };
        const older = arrow("‹", "Show older comments");
        const newer = arrow("›", "Show newer comments");
        const close = document.createElement("button");
        close.type = "button";
        close.className = "at-diag-close";
        close.textContent = "✕";
        close.title = "Close history";
        close.setAttribute("aria-label", "Close history");
        close.addEventListener("click", () => this.toggleHistory(null));
        head.append(title, who, arrows, close);
        el.appendChild(head);

        if (entries.length === 0) {
            const empty = document.createElement("div");
            empty.className = "at-history-empty";
            empty.textContent = "No saved comments for this row.";
            el.appendChild(empty);
            return;
        }
        for (const e of buildAll(true)) byMonth.set(e.month, e);
        const track = document.createElement("ol");
        track.className = "at-history-track";
        // The year's months are always single points; only older comments are grouped by quarter
        const recent = span ? entries.filter(e => e.month >= span.from).length : h.recentMonths.value;
        for (const item of groupOlder(entries, recent)) {
            if (item.kind === "month") {
                track.appendChild(this.historyItem(item.entry, label, prevOf(item.entry.month)));
                continue;
            }
            const open = this.openQuarters.has(item.key);
            const q = this.quarterItem(item.key, item.label, item.entries.length, open);
            q.dataset.quarter = item.key;
            track.appendChild(q);
            if (open) for (const e of item.entries) track.appendChild(this.historyItem(e, label, prevOf(e.month)));
        }
        const latestEntry = entries.find(e => e.latest);
        if (span && latestEntry) this.renderCompare(row.customer, row.label, latestEntry.month, label);
        el.appendChild(track);
        // Newest is on the right: show it first when the line is wider than the visual.
        // Until the user scrolls, the line stays at the right end also when the panel
        // gets its size later (in Power BI the first draw can come before the layout).
        let stickRight = keepScroll === null;
        track.scrollLeft = keepScroll ?? track.scrollWidth;
        if (this.scrollToQuarter !== null) {
            const q = track.querySelector<HTMLElement>(`li[data-quarter="${this.scrollToQuarter}"]`);
            if (q) {
                track.scrollLeft = q.offsetLeft - track.offsetLeft;
                stickRight = false;
            }
            this.scrollToQuarter = null;
        }
        const atRight = () => track.scrollLeft + track.clientWidth >= track.scrollWidth - 2;
        const update = () => {
            const overflow = track.scrollWidth > track.clientWidth + 2;
            arrows.style.visibility = overflow ? "" : "hidden";
            older.classList.toggle("off", track.scrollLeft <= 2);
            newer.classList.toggle("off", track.scrollLeft + track.clientWidth >= track.scrollWidth - 2);
        };
        // Own short animation: smooth scrollBy is ignored in some hosts
        const page = (dir: 1 | -1) => {
            const from = track.scrollLeft;
            const to = Math.max(0, Math.min(track.scrollWidth - track.clientWidth, from + dir * track.clientWidth * 0.8));
            // Timer, not requestAnimationFrame: that does not run while the page is in the background
            const start = Date.now();
            const step = () => {
                const t = Math.min((Date.now() - start) / 200, 1);
                track.scrollLeft = from + (to - from) * (1 - Math.pow(1 - t, 3));
                update();
                if (t < 1) window.setTimeout(step, 16);
            };
            step();
        };
        older.addEventListener("click", () => page(-1));
        newer.addEventListener("click", () => page(1));
        track.addEventListener("scroll", () => {
            if (track.clientWidth > 0) stickRight = atRight();
            this.tipEl.style.display = "none";
            update();
        }, { passive: true });
        this.trackObserver?.disconnect();
        this.trackObserver = new ResizeObserver(() => {
            if (stickRight) track.scrollLeft = track.scrollWidth;
            update();
        });
        this.trackObserver.observe(track);
        update();
    }

    /** A quarter of older months: "Q1 26 · 2 comments"; a click opens or closes it. */
    private quarterItem(key: string, label: string, count: number, open: boolean): HTMLLIElement {
        const li = document.createElement("li");
        li.className = "quarter" + (open ? " open" : "");
        const dot = document.createElement("span");
        dot.className = "at-history-dot";
        const head = document.createElement("div");
        head.className = "at-history-month";
        const link = document.createElement("button");
        link.type = "button";
        link.className = "at-history-link" + (open ? " open" : "");
        link.textContent = `${label} ${open ? "▾" : "▸"}`;
        link.title = open ? `Close ${label}` : `Show the months in ${label}`;
        link.setAttribute("aria-expanded", String(open));
        link.addEventListener("click", () => {
            if (this.openQuarters.has(key)) this.openQuarters.delete(key);
            else {
                this.openQuarters.add(key);
                this.scrollToQuarter = key;
            }
            this.renderHistory();
        });
        head.appendChild(link);
        const n = document.createElement("div");
        n.className = "at-history-revs";
        n.textContent = `${count} comment${count === 1 ? "" : "s"}`;
        li.append(dot, head, n);
        return li;
    }

    /** Closes the gear menu (in the year list). */
    private closeHistoryMenu(): void {
        this.historyMenuOpen = false;
        this.yearEl.querySelector(".at-history-menu")?.remove();
        this.yearEl.querySelector(".at-history-gear")?.classList.remove("on");
    }

    /**
     * One month on the timeline: "Dec 2026" (Latest), "Total WIP 31.12", the amount with
     * the change from the month before, the breakdown bars for this and the previous month,
     * category, the comment and who submitted it.
     */
    private historyItem(e: HistoryEntry, label: string, prev?: HistoryEntry): HTMLLIElement {
        const li = document.createElement("li");
        li.className = [e.latest ? "latest" : "", e.removed ? "removed" : "", e.noComment ? "nocomment" : "", e.future ? "future" : ""].filter(Boolean).join(" ");
        const dot = document.createElement("span");
        dot.className = "at-history-dot";
        const month = document.createElement("div");
        month.className = "at-history-month";
        const name = longMonth(e.month);
        month.appendChild(document.createTextNode(name));
        if (e.latest) {
            const tag = document.createElement("span");
            tag.className = "at-history-tag";
            tag.textContent = "Latest";
            month.appendChild(tag);
            if (this.yearData && this.yearData.entries.length) {
                // ▴ opens the year list over the whole visual
                const up = document.createElement("button");
                up.type = "button";
                up.className = "at-year-btn";
                up.textContent = "▴";
                up.title = "Show the 14 months";
                up.setAttribute("aria-label", up.title);
                up.addEventListener("click", ev => {
                    ev.stopPropagation();
                    this.yearOpen = true;
                    this.closeHistoryMenu();
                    this.renderYear();
                });
                month.appendChild(up);
            }
        }
        li.append(dot, month);

        // "Total WIP 31.12": the report date the amount belongs to
        const as = document.createElement("div");
        as.className = "at-hc-label";
        as.appendChild(document.createTextNode(`${label || "Amount"} `));
        const date = document.createElement("span");
        if (e.snapshotDate) {
            date.textContent = `${String(e.snapshotDate.getDate()).padStart(2, "0")}.${String(e.snapshotDate.getMonth() + 1).padStart(2, "0")}`;
            const full = keyText(e.snapshotDate).split("-").reverse().join(".");
            date.title = e.assumedDate ? `Report date not saved – end of month (${full}) shown` : `Report date ${full}`;
        }
        as.appendChild(date);
        if (!e.removed) {
            const amount = document.createElement("div");
            amount.className = "at-hc-amount";
            const big = document.createElement("strong");
            big.textContent = e.amount !== null ? this.format.format(e.amount, "#,0") : "–";
            amount.appendChild(big);
            const cur = this.settings.historyCard.currency.value.trim();
            if (cur && e.amount !== null) {
                const c = document.createElement("span");
                c.className = "at-hc-cur";
                c.textContent = cur;
                amount.appendChild(c);
            }
            if (e.delta && e.amount !== null) {
                const before = e.amount - e.delta;
                const chg = document.createElement("span");
                chg.className = "at-hc-delta " + (e.delta > 0 ? "up" : "down");
                const pct = before !== 0 ? ` (${this.percent(e.delta / Math.abs(before))})` : "";
                chg.textContent = `${e.delta > 0 ? "▲" : "▼"} ${this.format.format(Math.abs(e.delta), "#,0")}`;
                chg.title = `Change from ${prev ? longMonth(prev.month) : "the month before"}${pct}`;
                amount.appendChild(chg);
            }
            li.append(as, amount);
        }

        // Breakdown: this month, and the month before (muted) to compare
        const bars = document.createElement("div");
        bars.className = "at-bars";
        const current = this.breakdownBar(e, label, false, prev ? { prev, names: [Visual.tipName(e), Visual.tipName(prev)] } : undefined);
        if (current) {
            bars.append(this.barLabel(e.month, false), current);
            const before = prev ? this.breakdownBar(prev, label, true) : null;
            if (before && prev) bars.append(this.barLabel(prev.month, true), before);
            li.appendChild(bars);
        }

        if (e.category) {
            const chips = document.createElement("div");
            chips.className = "at-history-chips";
            const cat = document.createElement("span");
            cat.className = "at-history-chip cat";
            cat.textContent = e.category;
            chips.appendChild(cat);
            li.appendChild(chips);
        }

        const comment = document.createElement("div");
        comment.className = "at-hc-comment";
        comment.appendChild(Visual.commentIcon());
        const text = document.createElement("span");
        text.className = "at-history-text";
        text.textContent = e.removed ? "Comment removed" : e.noComment ? "No comment submitted" : e.comment ?? "";
        if (!e.removed && !e.noComment && e.comment) text.title = e.comment;
        comment.appendChild(text);
        li.appendChild(comment);

        // "torw · submitted 2 Dec, 12:34"
        const foot: string[] = [];
        if (e.by) foot.push(e.by.split("@")[0]);
        if (e.at) foot.push(`${e.removed ? "removed" : "submitted"} ${shortDateTime(e.at)}`);
        if (foot.length) {
            const f = document.createElement("div");
            f.className = "at-hc-foot";
            f.textContent = foot.join(" · ");
            f.title = [e.by, e.at ? dateTimeText(e.at) : ""].filter(Boolean).join(" · ");
            li.appendChild(f);
        }
        return li;
    }

    private barLabel(month: number, previous: boolean): HTMLElement {
        const l = document.createElement("span");
        l.className = "at-bars-month" + (previous ? " prev" : "");
        l.textContent = MONTH_NAMES[(month % 100) - 1];
        return l;
    }

    /** "+6,9 %" in the report's locale. */
    private percent(v: number): string {
        const n = new Intl.NumberFormat(this.host.locale || "nb-NO", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(Math.abs(v) * 100);
        return `${v < 0 ? "−" : "+"}${n} %`;
    }

    private static commentIcon(): SVGElement {
        const ns = "http://www.w3.org/2000/svg";
        const svg = document.createElementNS(ns, "svg");
        svg.setAttribute("viewBox", "0 0 16 16");
        svg.setAttribute("class", "at-hc-icon");
        svg.setAttribute("aria-hidden", "true");
        const path = document.createElementNS(ns, "path");
        path.setAttribute("d", "M2.5 3h11v7.5h-6.5l-3 2.5v-2.5h-1.5z");
        svg.appendChild(path);
        return svg;
    }

    /** Gear bottom left of the year list: "Show comment history" (earlier versions and cleared comments; off by default). */
    /**
     * The gear (v1.17.2): after the code "mc" the comment history shows at once (no menu);
     * a click on the gear while it shows hides it again, the next click shows it (no code again).
     */
    /** v1.45.3: the gear only with the Revisions field and Format › History › Comment history settings (⚙). */
    private gearEnabled(): boolean {
        return this.hasRevisionsField && this.settings.historyCard.showGear.value;
    }

    private historySettings(): HTMLElement {
        const wrap = document.createElement("span");
        wrap.className = "at-history-settings";
        const gear = document.createElement("button");
        gear.type = "button";
        const shown = !this.hideRevisions;
        gear.className = "at-history-gear" + (shown || this.historyMenuOpen ? " on" : "");
        gear.textContent = "⚙";
        gear.title = shown ? "Hide the comment history" : "Show the comment history";
        gear.setAttribute("aria-label", gear.title);
        gear.setAttribute("aria-pressed", String(shown));
        wrap.appendChild(gear);
        const setShown = (v: boolean) => {
            this.hideRevisions = !v;
            this.hideRemoved = !v;
            this.historyMenuOpen = false;
            this.renderHistory();
        };
        // Code first: a guard against clicks, not real security
        const menu = () => {
            const m = document.createElement("div");
            m.className = "at-history-menu";
            const code = document.createElement("input");
            code.type = "password";
            code.className = "at-history-code";
            code.placeholder = "Code";
            code.autocomplete = "off";
            code.setAttribute("aria-label", "Code for the comment history");
            const msg = document.createElement("div");
            msg.className = "at-history-code-msg";
            code.addEventListener("input", () => {
                msg.textContent = "";
                if (code.value.trim().toLowerCase() === "mc") {
                    this.historyUnlocked = true;
                    setShown(true);
                }
            });
            code.addEventListener("keydown", ev => {
                ev.stopPropagation();
                if (ev.key === "Enter") msg.textContent = "Wrong code";
            });
            m.append(code, msg);
            window.setTimeout(() => code.focus(), 0);
            return m;
        };
        // The menu is fixed (opens upwards from the gear), so the scrolling list does not cut it off
        const open = () => {
            const m = menu();
            wrap.appendChild(m);
            const place = () => {
                const r = gear.getBoundingClientRect();
                m.style.left = `${Math.max(4, Math.min(r.left, window.innerWidth - m.offsetWidth - 4))}px`;
                const above = r.top - m.offsetHeight - 4;
                m.style.top = `${above >= 4 ? above : r.bottom + 4}px`;
            };
            place();
            window.requestAnimationFrame(place);
        };
        if (this.historyMenuOpen && !this.historyUnlocked) open();
        gear.addEventListener("click", () => {
            if (shown) return setShown(false);
            if (this.historyUnlocked) return setShown(true);
            this.historyMenuOpen = !this.historyMenuOpen;
            gear.classList.toggle("on", this.historyMenuOpen);
            if (this.historyMenuOpen) open();
            else wrap.querySelector(".at-history-menu")?.remove();
        });
        return wrap;
    }

    private barColors(): string[] {
        const h = this.settings.historyCard;
        return [h.color1, h.color2, h.color3, h.color4].map(c => c.value?.value || "#a19f9d");
    }

    /**
     * The year list over the whole visual: one row per month of the rolling 14 months,
     * newest first, with the amount, the change, the age split (Net On Account to the
     * left of zero) and the comment; the legend top right and a column chart at the bottom.
     */
    private renderYear(): void {
        if (this.compareListOpen) {
            this.renderCompareList();
            return;
        }
        const el = this.yearEl;
        const data = this.yearData;
        if (!this.yearOpen || !data) {
            if (!data) this.yearOpen = false;
            el.style.display = "none";
            el.replaceChildren();
            return;
        }
        this.tipEl.style.display = "none";
        el.replaceChildren();
        el.style.display = "";
        const head = document.createElement("div");
        head.className = "at-year-head";
        const title = document.createElement("strong");
        title.textContent = "Comment history";
        const who = document.createElement("span");
        who.className = "at-history-row";
        who.textContent = `${data.who} · ${longMonth(data.from)} – ${longMonth(data.to)}`;
        const down = document.createElement("button");
        down.type = "button";
        // v1.27: a back arrow at the far left: to the table, or from a month's versions to all months
        down.className = "at-back-arrow";
        down.textContent = "\u2190";
        down.title = "Back to the table (Esc)";
        down.setAttribute("aria-label", down.title);
        down.addEventListener("click", () => {
            if (this.openRevMonths.size) this.openRevMonths.clear();
            else this.yearOpen = false;
            this.renderYear();
        });
        // v1.34: the back arrow beside the title, the checkboxes and the gear on the same line
        head.append(down, title, who);
        const n = this.barSegmentCount();
        // v1.22: a month's comment texts (newest first): who submitted each one, and who later changed
        // (Edited) or cleared (Removed) it. A clearing is the end of the text it removed, not a row of its own.
        const textsOf = (m: number): CommentText[] => {
            const out: CommentText[] = [];
            for (const r of [...(data.revisions.get(m) ?? [])].reverse()) {
                const last = out[out.length - 1];
                if (r.removed) {
                    if (last && !last.end) last.end = { by: r.by, at: r.at, kind: "removed" };
                    continue;
                }
                if (last && !last.end) last.end = { by: r.by, at: r.at, kind: "edited" };
                out.push({ text: [r.category, r.comment].filter(Boolean).join(" \u2013 "), by: r.by, at: r.at, date: r.snapshotDate, end: null });
            }
            return out.reverse();
        };
        // One scale for every row: Net On Account left of zero, the age buckets right of it
        const negMax = Math.max(0, ...data.entries.map(e => -Math.min(Visual.netValue(e.details) ?? 0, 0)));
        const posMax = Math.max(1, ...data.entries.map(e => Visual.bucketSum(e.details, n) || Math.max(e.amount ?? 0, 0)));
        // v1.21: with a month's earlier versions open, only that month is shown (like ▾ on a customer)
        // v1.32: a cleared month shows "No comment submitted"; every text it had is then an earlier version
        const removedOf = (m: number) => !!data.entries.find(e => e.month === m)?.removed;
        const olderOf = (m: number) => textsOf(m).length - (removedOf(m) ? 0 : 1);
        const focus = [...this.openRevMonths].find(m => olderOf(m) > 0 && data.entries.some(e => e.month === m)) ?? null;
        // v1.25: in a month's versions, "‹ All months" (or Esc) goes back to the list
        if (focus !== null) {
            down.title = "Back to all months (Esc)";
            down.setAttribute("aria-label", down.title);
        }
        // v1.25: the checkboxes in the top right corner; v1.27: the gear right of them (v1.45.3: Format › History).
        // v1.34: not in a month's versions; the legend is under the chart (bottom right)
        if (focus === null) {
            head.append(this.partToggles(this.yearShow, () => this.renderYear()));
            if (this.gearEnabled()) head.appendChild(this.historySettings());
        }
        el.appendChild(head);
        const grid = document.createElement("div");
        // v1.22: the open versions get the columns Submitted by and Changed by
        grid.className = focus !== null ? "at-year-grid versions" : "at-year-grid";
        // v1.32: a month's versions without Total WIP, Change and Age split
        // v1.35: a month's versions as a log, one row per action (narrower: Comment at most 240 px, one By column)
        grid.style.gridTemplateColumns = focus !== null
            ? "74px 96px 78px minmax(140px, 240px) minmax(70px, 110px)"
            : "74px 96px 100px minmax(120px, 1.2fr) minmax(160px, 1.5fr) minmax(110px, 140px)";
        // v1.29: Submitted by in its own column (and Changed by in a month's versions)
        const heads = focus !== null ? ["Month", "When", "Action", "Comment", "By"]
            : ["Month", data.label || "Amount", "Change", "Age split", "Comment", "Submitted by"];
        for (const t of heads) {
            const c = document.createElement("div");
            c.className = "at-year-hd";
            c.textContent = t;
            grid.appendChild(c);
        }
        const rows = [...data.entries].reverse().filter(e => focus === null || e.month === focus);
        rows.forEach(e => {
            const cls = (extra: string) => ["at-year-cell", extra, e.month === data.to ? "now" : "", e.noComment ? "rep" : "",
                e.removed ? "removed" : ""].filter(Boolean).join(" ");
            const cell = (extra: string) => {
                const c = document.createElement("div");
                c.className = cls(extra);
                grid.appendChild(c);
                return c;
            };
            cell("mon").textContent = longMonth(e.month);
            const texts = textsOf(e.month);
            if (focus === e.month) {
                // v1.35: what happened, newest first: Submitted, Edited, Removed.
                // v1.41: the newest action on the month's own row (no blank row above the log)
                const events = Visual.commentEvents(texts);
                // v1.42: when the comment was removed, the month's row shows that there is none now (the removal in the log below)
                if (events.length && events[0].kind !== "removed") {
                    this.eventRow(grid, events[0], true);
                    events.slice(1).forEach(ev => this.eventRow(grid, ev));
                    return;
                }
                cell("when");
                cell("act");
                const none = document.createElement("div");
                none.className = "at-year-text none";
                none.textContent = "No comment submitted";
                cell("com").appendChild(none);
                cell("who");
                events.forEach(ev => this.eventRow(grid, ev));
                return;
            }
            cell("num").textContent = e.amount !== null ? this.format.format(e.amount, "#,0") : "–";
            const chg = cell("chg");
            if (e.delta && e.amount !== null) {
                const before = e.amount - e.delta;
                const chip = document.createElement("span");
                chip.className = "at-hc-delta " + (e.delta > 0 ? "up" : "down");
                chip.textContent = `${e.delta > 0 ? "▲" : "▼"} ${this.format.format(Math.abs(e.delta), "#,0")}`;
                if (before !== 0) chip.title = this.percent(e.delta / Math.abs(before));
                chg.appendChild(chip);
            }
            const barCell = cell("bar");
            const pe = data.entries[data.entries.indexOf(e) - 1];
            const bar = this.scaledAgeBar(e.details, e.amount, negMax, posMax, data.label,
                pe ? { names: [Visual.tipName(e), Visual.tipName(pe)], details: pe.details, amount: pe.amount } : undefined);
            if (bar) barCell.appendChild(bar);
            const com = cell("com");
            const text = document.createElement("div");
            // v1.32: a cleared month reads "No comment submitted" (its current value), not "Comment removed"
            text.className = "at-year-text" + (e.removed ? " none" : "");
            text.textContent = e.removed || e.noComment ? "No comment submitted" : e.comment ?? "";
            com.appendChild(text);
            const sub = cell("by");
            sub.textContent = Visual.submittedText(e);
            if (e.at) sub.title = `${e.removed ? "Removed" : "Submitted"} ${dateTimeText(e.at)}`;
            // "3 earlier versions ▸" opens the month's versions (back with ← or Esc; v1.32: no "Hide")
            const older = olderOf(e.month);
            if (older < 1) return;
            const tog = document.createElement("button");
            tog.type = "button";
            tog.className = "at-rev-toggle";
            tog.textContent = `${older} earlier version${older === 1 ? "" : "s"} \u25B8`;
            tog.setAttribute("aria-expanded", "false");
            tog.addEventListener("click", () => {
                this.openRevMonths.clear();
                this.openRevMonths.add(e.month);
                this.renderYear();
                el.scrollTop = 0;
            });
            com.appendChild(tog);
        });
        if (this.yearShow.categories || focus !== null) el.appendChild(grid);
        // v1.25: the numbers as a table, like Compare dates (newest month first)
        // v1.26: not in a month's versions; the columns line up with the list above and the comment is last
        if (this.yearShow.table && focus === null) {
            const comments = data.entries.map(e => e.removed || e.noComment ? null : e.comment ?? null);
            const table = this.compareTable(data.entries.map(e => ({ label: longMonth(e.month) })), data.entries, data.label, "Month", 0, comments,
                data.entries.map(e => Visual.submittedText(e)), data.entries.map(e => ({
                    count: olderOf(e.month),
                    open: () => {
                        this.openRevMonths.clear();
                        this.openRevMonths.add(e.month);
                        this.renderYear();
                        el.scrollTop = 0;
                    }
                })));
            el.appendChild(table);
            // Comment and Submitted by start where the list's columns start (the text after the cell padding)
            const hd = grid.isConnected ? grid.children[4] as HTMLElement | undefined : undefined;
            const hs = grid.isConnected ? grid.children[5] as HTMLElement | undefined : undefined;
            const col = table.querySelector<HTMLElement>("col.c-com"), colBy = table.querySelector<HTMLElement>("col.c-by");
            if (hd && hs && col && colBy) {
                const right = table.getBoundingClientRect().right;
                const by = right - hs.getBoundingClientRect().left + 6;
                const com = hs.getBoundingClientRect().left - hd.getBoundingClientRect().left;
                if (by > 60 && com > 60) {
                    colBy.style.width = `${Math.round(by)}px`;
                    col.style.width = `${Math.round(com)}px`;
                }
            }
        }

        // Columns per month (oldest left): age buckets up, Net On Account down, Total WIP as a dashed line.
        // v1.25: not in a month's versions
        if (this.yearShow.history && focus === null) {
            const chart = document.createElement("div");
            chart.className = "at-year-chart";
            el.appendChild(chart);
            this.drawYearChart(chart, data.entries, data.to);
        }

    }

    /** The compared dates (YYYY-MM-DD, oldest first); default the last day of the two last months. */
    private compareList(): string[] {
        // v1.39: default the last day of the two last months (e.g. 31.10 and 30.11 in December)
        const now = new Date();
        const fallback = [isoDate(new Date(now.getFullYear(), now.getMonth() - 1, 0)), isoDate(new Date(now.getFullYear(), now.getMonth(), 0))];
        const list = (this.compareDates ?? fallback).slice().sort();
        // Always two dates at least; the same day twice is kept (e.g. today and today)
        return list.length >= 2 ? list : fallback;
    }

    /**
     * A date's values. With the Daily values field: that day, or the nearest day before it with values
     * (at most 10 days back, e.g. a weekend); `assumedDate` marks that. Without it: the month's values.
     */
    private compareEntry(customer: string, iso: string): HistoryEntry {
        const d = new Date(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
        const m = monthKey(d);
        const days = this.daily.get(customer);
        if (days && days.size) {
            // The day, or the nearest day before it with values (at most 10 days back, e.g. over a weekend)
            const limit = isoDate(new Date(d.getFullYear(), d.getMonth(), d.getDate() - 10));
            const hit = Array.from(days.keys()).filter(k => k <= iso && k >= limit).sort().pop();
            const v = hit ? days.get(hit) : undefined;
            // v1.43: no day yet (e.g. Compare date column: the day is still loading): the month's values below
            if (v) {
                return { month: v.date ? monthKey(v.date) : m, at: null, by: null, amount: v.amount ?? null, category: null, snapshotDate: v.date ?? d,
                    details: v.details ?? [], comment: null, delta: null, latest: false, removed: false, noComment: true,
                    assumedDate: hit !== iso };
            }
        }
        const v = (this.monthly.get(customer) ?? new Map<number, MonthValue>()).get(m);
        return { month: m, at: null, by: null, amount: v?.amount ?? null, category: null, snapshotDate: d,
            details: v?.details ?? [], comment: null, delta: null, latest: false, removed: false, noComment: true,
            monthFallback: this.daily.size > 0 || this.dateFilter !== null };
    }

    /** "Values of 14.11.2026 (nearest day with values before 15.11.2026)" for a picked date. */
    private compareNote(e: HistoryEntry, iso: string): string {
        const dmy = (s: string) => s.split("-").reverse().join(".");
        if (e.amount === null) return `No values for ${dmy(iso)}`;
        if (e.monthFallback) return `No daily values for ${dmy(iso)} (yet): the values of ${longMonth(e.month)}`;
        if (!this.daily.size) return `The report has one value per month: the values of ${longMonth(e.month)}`;
        return e.assumedDate ? `Values of ${dmy(isoDate(e.snapshotDate))} (nearest day with values before ${dmy(iso)})` : `Values of ${dmy(iso)}`;
    }

    /**
     * The Compare box (v1.19): its own box left of Comment history. The card is laid out line for line
     * like a month card: the two newest compared dates, Total WIP, the change and the age split of both.
     * ▴ opens the list of every compared date (more can be added there); ✕ hides the card.
     */
    private renderCompare(customer: string, who: string, latest: number, label: string): void {
        const el = this.compareEl;
        this.compareCtx = { customer, who, latest, label };
        el.replaceChildren();
        el.style.display = "";
        el.classList.toggle("off", !this.compareOn);
        if (!this.compareOn) {
            const add = document.createElement("button");
            add.type = "button";
            add.className = "at-cmp-tab";
            add.textContent = "+ Compare";
            add.title = "Show Compare again";
            add.setAttribute("aria-label", add.title);
            add.addEventListener("click", () => {
                this.compareOn = true;
                this.renderHistory();
            });
            el.appendChild(add);
            return;
        }
        const head = document.createElement("div");
        head.className = "at-history-head";
        const title = document.createElement("strong");
        title.textContent = "Compare";
        const up = document.createElement("button");
        up.type = "button";
        up.className = "at-year-btn";
        up.textContent = "\u25B4";
        up.title = "Show the compared dates";
        up.setAttribute("aria-label", up.title);
        up.addEventListener("click", () => {
            this.yearOpen = false;
            this.compareListOpen = true;
            this.renderYear();
        });
        const close = document.createElement("button");
        close.type = "button";
        close.className = "at-diag-close";
        close.textContent = "\u2715";
        close.title = "Remove the comparison";
        close.setAttribute("aria-label", close.title);
        close.addEventListener("click", () => {
            this.compareOn = false;
            this.renderHistory();
        });
        head.append(title, close);
        el.appendChild(head);

        const dates = this.compareList();
        const a = this.compareEntry(customer, dates[dates.length - 2]), b = this.compareEntry(customer, dates[dates.length - 1]);
        const noteA = this.compareNote(a, dates[dates.length - 2]), noteB = this.compareNote(b, dates[dates.length - 1]);
        if (a.amount !== null && b.amount !== null) b.delta = b.amount - a.amount;
        const card = this.historyItem(b, label, a);
        card.className = "compare";
        // Labels show the dates picked (the values may be of the nearest day before, see the date's tooltip)
        const picked = (iso: string) => new Date(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
        a.snapshotDate = picked(dates[dates.length - 2]);
        b.snapshotDate = picked(dates[dates.length - 1]);
        const dayMonth = (d: Date) => `${MONTH_NAMES[d.getMonth()]} ${String(d.getDate()).padStart(2, "0")}`;
        const dmy = (d: Date) => isoDate(d).split("-").reverse().join(".");
        // Line 1: "Sep 30 → Oct 31"
        const line1 = card.querySelector(".at-history-month");
        line1.replaceChildren(document.createTextNode(`${dayMonth(a.snapshotDate)} \u2192 ${dayMonth(b.snapshotDate)}`));
        // ▴ on the first line, level with ▴ by Latest (v1.20.2)
        line1.appendChild(up);
        // v1.35: no "+2" count for more compared dates (▴ shows them all)
        // Line 2: "Total WIP 30.09.26 → 31.10.26", each date opens a date picker
        const as = card.querySelector(".at-hc-label");
        const pa = this.datePick(dates.length - 2, dates, true), pb = this.datePick(dates.length - 1, dates, true);
        pa.title = noteA;
        pb.title = noteB;
        as.replaceChildren(document.createTextNode(`${label || "Amount"} `), pa, document.createTextNode(" \u2192 "), pb);
        const delta = card.querySelector<HTMLElement>(".at-hc-delta");
        if (delta) delta.title = delta.title.replace(/^Change from [^(]*/, `Change from ${dmy(a.snapshotDate)} `);
        const labels = card.querySelectorAll<HTMLElement>(".at-bars-month");
        if (labels[0]) labels[0].textContent = dayMonth(b.snapshotDate);
        if (labels[1]) labels[1].textContent = dayMonth(a.snapshotDate);
        // No comment line on the Compare card (v1.20.2)
        card.querySelector(".at-hc-comment")?.remove();
        const track = document.createElement("ol");
        track.className = "at-history-track at-cmp-track";
        track.appendChild(card);
        el.appendChild(track);
    }

    /** The dates Compare can pick (v1.20.2): from the first day of the rolling 14 months up to today. */
    private compareRange(latest: number): { min: string; max: string } {
        const from = yearWindow(latest).from;
        return { min: isoDate(new Date(Math.floor(from / 100), from % 100 - 1, 1)), max: isoDate(new Date()) };
    }

    /**
     * A compared date (v1.20.2): a small link ("30.09.26", or "30.09.2026" in the list) that opens
     * a compact calendar; picking a day replaces date number `index` (the same day twice is allowed).
     */
    private datePick(index: number, dates: string[], short: boolean): HTMLElement {
        const value = dates[index];
        const b = document.createElement("button");
        b.type = "button";
        b.className = short ? "at-cmp-date" : "at-cmp-date long";
        b.textContent = short ? `${value.slice(8, 10)}.${value.slice(5, 7)}.${value.slice(2, 4)}` : value.split("-").reverse().join(".");
        b.title = "Pick a date";
        b.setAttribute("aria-haspopup", "dialog");
        b.addEventListener("click", ev => {
            ev.stopPropagation();
            const range = this.compareCtx ? this.compareRange(this.compareCtx.latest) : { min: "0000-01-01", max: "9999-12-31" };
            this.openDatePicker(b, value, range, iso => {
                const next = dates.slice();
                next[index] = iso;
                this.compareDates = next;
                this.renderHistory();
            });
        });
        return b;
    }

    /** A compact calendar under `anchor` (Mon-first weeks); days outside the range are off. Esc or a click outside closes it. */
    private openDatePicker(anchor: HTMLElement, value: string, range: { min: string; max: string }, onPick: (iso: string) => void): void {
        this.closeDatePicker();
        const pop = document.createElement("div");
        pop.className = "at-dp";
        pop.setAttribute("role", "dialog");
        pop.setAttribute("aria-label", "Pick a date");
        let shown = new Date(Number(value.slice(0, 4)), Number(value.slice(5, 7)) - 1, 1);
        const today = isoDate(new Date());
        const monthOf = (iso: string) => iso.slice(0, 7);
        const draw = () => {
            pop.replaceChildren();
            const head = document.createElement("div");
            head.className = "at-dp-head";
            const ym = isoDate(shown).slice(0, 7);
            const nav = (text: string, label: string, step: number, off: boolean) => {
                const n = document.createElement("button");
                n.type = "button";
                n.className = "at-dp-nav";
                n.textContent = text;
                n.title = label;
                n.setAttribute("aria-label", label);
                n.disabled = off;
                n.addEventListener("click", ev => {
                    ev.stopPropagation();
                    shown = new Date(shown.getFullYear(), shown.getMonth() + step, 1);
                    draw();
                });
                return n;
            };
            const title = document.createElement("span");
            title.textContent = `${MONTH_NAMES[shown.getMonth()]} ${shown.getFullYear()}`;
            head.append(nav("\u2039", "Previous month", -1, ym <= monthOf(range.min)), title, nav("\u203A", "Next month", 1, ym >= monthOf(range.max)));
            pop.appendChild(head);
            const grid = document.createElement("div");
            grid.className = "at-dp-grid";
            for (const d of ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"]) {
                const c = document.createElement("span");
                c.className = "at-dp-wd";
                c.textContent = d;
                grid.appendChild(c);
            }
            const lead = (shown.getDay() + 6) % 7;
            for (let k = 0; k < lead; k++) grid.appendChild(document.createElement("span"));
            const days = new Date(shown.getFullYear(), shown.getMonth() + 1, 0).getDate();
            for (let day = 1; day <= days; day++) {
                const iso = isoDate(new Date(shown.getFullYear(), shown.getMonth(), day));
                const c = document.createElement("button");
                c.type = "button";
                c.className = "at-dp-day" + (iso === value ? " on" : "") + (iso === today ? " today" : "");
                c.textContent = String(day);
                c.disabled = iso < range.min || iso > range.max;
                c.addEventListener("click", ev => {
                    ev.stopPropagation();
                    this.closeDatePicker();
                    onPick(iso);
                });
                grid.appendChild(c);
            }
            pop.appendChild(grid);
            const foot = document.createElement("div");
            foot.className = "at-dp-foot";
            const t = document.createElement("button");
            t.type = "button";
            t.className = "at-dp-today";
            t.textContent = "Today";
            t.disabled = today < range.min || today > range.max;
            t.addEventListener("click", ev => {
                ev.stopPropagation();
                this.closeDatePicker();
                onPick(today);
            });
            foot.appendChild(t);
            pop.appendChild(foot);
        };
        draw();
        pop.addEventListener("click", ev => ev.stopPropagation());
        (this.tipEl.parentElement ?? document.body).appendChild(pop);
        const r = anchor.getBoundingClientRect();
        const left = Math.max(4, Math.min(r.left, window.innerWidth - pop.offsetWidth - 4));
        const below = r.bottom + 4 + pop.offsetHeight <= window.innerHeight;
        pop.style.left = `${left}px`;
        pop.style.top = `${below ? r.bottom + 4 : Math.max(4, r.top - pop.offsetHeight - 4)}px`;
        this.datePickerEl = pop;
    }

    private closeDatePicker(): void {
        this.datePickerEl?.remove();
        this.datePickerEl = null;
    }

    /** ▴ on Compare: every compared date over the whole visual, like the 14-month list; dates can be added and removed. */
    private renderCompareList(): void {
        const el = this.yearEl;
        const ctx = this.compareCtx;
        if (!ctx) {
            this.compareListOpen = false;
            el.style.display = "none";
            return;
        }
        this.tipEl.style.display = "none";
        el.replaceChildren();
        el.style.display = "";
        const dates = this.compareList();
        const entries = dates.map(d => this.compareEntry(ctx.customer, d));
        entries.forEach((e, i) => {
            const p = entries[i - 1];
            if (p && p.amount !== null && e.amount !== null) e.delta = e.amount - p.amount;
        });
        const head = document.createElement("div");
        head.className = "at-year-head";
        const title = document.createElement("strong");
        title.textContent = "Compare dates";
        const who = document.createElement("span");
        who.className = "at-history-row";
        who.textContent = ctx.who;
        const down = document.createElement("button");
        down.type = "button";
        down.className = "at-back-arrow";
        down.textContent = "\u2190";
        down.title = "Back to the table (Esc)";
        down.setAttribute("aria-label", down.title);
        down.addEventListener("click", () => {
            this.compareListOpen = false;
            this.renderYear();
        });
        head.append(down, title, who);
        head.append(this.partToggles(this.cmpShow, () => this.renderYear()));
        el.appendChild(head);
        // v1.37: the dates are picked on a timeline above the three visuals
        el.appendChild(this.compareTimeline(dates, this.compareRange(ctx.latest)));

        const n = this.barSegmentCount();
        const negMax = Math.max(0, ...entries.map(e => -Math.min(Visual.netValue(e.details) ?? 0, 0)));
        const posMax = Math.max(1, ...entries.map(e => Visual.bucketSum(e.details, n) || Math.max(e.amount ?? 0, 0)));
        const grid = document.createElement("div");
        grid.className = "at-year-grid at-cmp-grid";
        for (const t of ["Reporting Date", ctx.label || "Amount", "Change", "Age split"]) {
            const c = document.createElement("div");
            c.className = "at-year-hd";
            c.textContent = t;
            grid.appendChild(c);
        }
        [...entries].reverse().forEach((e, k) => {
            const iso = dates[dates.length - 1 - k];
            const cell = (extra: string) => {
                const c = document.createElement("div");
                c.className = "at-year-cell " + extra;
                grid.appendChild(c);
                return c;
            };
            // v1.37: the date as text (it is changed on the timeline)
            const mon = cell("mon");
            mon.textContent = iso.split("-").reverse().join(".");
            mon.title = this.compareNote(e, iso);
            cell("num").textContent = e.amount !== null ? this.format.format(e.amount, "#,0") : "\u2013";
            const chg = cell("chg");
            if (e.delta && e.amount !== null) {
                const before = e.amount - e.delta;
                const chip = document.createElement("span");
                chip.className = "at-hc-delta " + (e.delta > 0 ? "up" : "down");
                chip.textContent = `${e.delta > 0 ? "\u25B2" : "\u25BC"} ${this.format.format(Math.abs(e.delta), "#,0")}`;
                if (before !== 0) chip.title = this.percent(e.delta / Math.abs(before));
                chg.appendChild(chip);
            }
            const pi = entries.length - 2 - k, pe = pi >= 0 ? entries[pi] : null;
            const bar = this.scaledAgeBar(e.details, e.amount, negMax, posMax, ctx.label,
                pe ? { names: [Visual.tipNameOf(iso), Visual.tipNameOf(dates[pi])], details: pe.details, amount: pe.amount } : undefined);
            const barCell = cell("bar");
            if (bar) barCell.appendChild(bar);
        });
        // v1.28: the rows and the table on the left, the chart on the right when there is room (else under them)
        const body = document.createElement("div");
        body.className = "at-cmp-body";
        const main = document.createElement("div");
        main.className = "at-cmp-main";
        body.appendChild(main);
        el.appendChild(body);
        if (this.cmpShow.categories) main.appendChild(grid);
        // v1.33: where Age split starts (the first three columns take only the room they need)
        const ageHd = grid.isConnected ? grid.children[3] as HTMLElement | undefined : undefined;
        const off = ageHd ? Math.max(0, Math.round(ageHd.getBoundingClientRect().left - grid.getBoundingClientRect().left)) : 0;
        if (this.cmpShow.table) {
            const dmy = (d: string) => d.split("-").reverse().join(".");
            // v1.38: from the left edge over the full width; Reporting Date as wide as in Visual 1 (so the dates line up)
            // v1.39: Reporting Date, Total WIP and Change as wide as in Visual 1, so the three columns line up
            // (Total WIP without side padding, so its numbers end where Visual 1's end; Change takes the gaps on both sides)
            const widthOf = (n: number, fallback: number) => {
                const h = grid.isConnected ? grid.children[n] as HTMLElement | undefined : undefined;
                return h ? Math.round(h.getBoundingClientRect().width) : fallback;
            };
            main.appendChild(this.compareTable(dates.map((d, i) => ({ label: dmy(d), title: this.compareNote(entries[i], d) })), entries, ctx.label,
                "Reporting Date", off, undefined, undefined, undefined, [widthOf(0, 96) + 14, widthOf(1, 82), widthOf(2, 86) + 28]));
        }
        if (this.cmpShow.history) {
            const chart = document.createElement("div");
            // v1.29: the chart at the bottom; v1.38: from the left edge, like Comment history
            chart.className = "at-year-chart";
            el.appendChild(chart);
            this.drawYearChart(chart, entries, -1, dates.map(d => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(2, 4)}`), dates.map(d => Visual.tipNameOf(d)));
        }
    }

    /**
     * v1.37: the compared dates on a timeline (the rolling 14 months up to today). A dot is a date: drag it to move
     * the date (arrow keys: a day, Shift: a month), click on the line to add a date, double-click (or Delete) removes it.
     */
    private compareTimeline(dates: string[], range: { min: string; max: string }): HTMLElement {
        const toDate = (iso: string) => new Date(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
        const from = toDate(range.min);
        const dayNo = (iso: string) => Math.round((toDate(iso).getTime() - from.getTime()) / 864e5);
        const span = Math.max(1, dayNo(range.max));
        const isoOf = (n: number) => isoDate(new Date(from.getFullYear(), from.getMonth(), from.getDate() + Math.min(span, Math.max(0, n))));
        const pct = (iso: string) => `${dayNo(iso) / span * 100}%`;
        const short = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(2, 4)}`;
        const box = document.createElement("div");
        box.className = "at-cmp-tl";
        const line = document.createElement("div");
        line.className = "at-cmp-tl-line";
        line.title = "Click to add a date";
        box.appendChild(line);
        const dayAt = (x: number) => {
            const r = line.getBoundingClientRect();
            return isoOf(Math.round((x - r.left) / Math.max(1, r.width) * span));
        };
        const save = (next: string[]) => {
            this.compareDates = next;
            this.renderHistory();
        };
        line.addEventListener("click", ev => save([...dates, dayAt(ev.clientX)]));
        // v1.37.1: Clear at the right end of the line: back to the two default dates (v1.39: the last day of the two last months)
        const clear = document.createElement("button");
        clear.type = "button";
        clear.className = "at-cmp-tl-clear";
        clear.textContent = "Clear";
        clear.title = "Remove the dates (back to the last day of the two last months)";
        clear.addEventListener("click", () => {
            this.compareDates = null;
            this.renderHistory();
        });
        box.appendChild(clear);
        // A tick for each month, the name on every month (every second when there are many)
        let months = 0;
        for (let d = new Date(from.getFullYear(), from.getMonth(), 1); isoDate(d) <= range.max; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
            const iso = isoDate(d);
            const tick = document.createElement("span");
            tick.className = "at-cmp-tl-tick";
            tick.style.left = pct(iso);
            box.appendChild(tick);
            if (months % 2 === 0) {
                const lab = document.createElement("span");
                lab.className = "at-cmp-tl-month";
                lab.style.left = pct(iso);
                lab.textContent = `${MONTH_NAMES[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`;
                box.appendChild(lab);
            }
            months++;
        }
        // v1.37.1: the date labels every other above and below the line (oldest first)
        const order = dates.map((iso, i) => ({ iso, i })).sort((a, b) => a.iso.localeCompare(b.iso) || a.i - b.i);
        const below = new Set(order.filter((_, n) => n % 2 === 1).map(x => x.i));
        dates.forEach((iso, i) => {
            const lab = document.createElement("span");
            lab.className = "at-cmp-tl-label" + (below.has(i) ? " below" : "");
            lab.style.left = pct(iso);
            lab.textContent = short(iso);
            const dot = document.createElement("span");
            dot.className = "at-cmp-tl-dot";
            dot.style.left = pct(iso);
            dot.tabIndex = 0;
            dot.setAttribute("role", "slider");
            dot.setAttribute("aria-valuetext", iso.split("-").reverse().join("."));
            dot.title = `${iso.split("-").reverse().join(".")} \u2013 drag to move (arrow keys: a day), double-click to remove`;
            const others = () => dates.filter((_, n) => n !== i);
            const move = (to: string) => {
                dot.style.left = lab.style.left = pct(to);
                lab.textContent = short(to);
            };
            dot.addEventListener("pointerdown", ev => {
                ev.preventDefault();
                dot.setPointerCapture(ev.pointerId);
                dot.classList.add("drag");
                let to = iso;
                const onMove = (e: PointerEvent) => {
                    to = dayAt(e.clientX);
                    move(to);
                };
                const onUp = () => {
                    dot.removeEventListener("pointermove", onMove);
                    dot.removeEventListener("pointerup", onUp);
                    dot.classList.remove("drag");
                    if (to !== iso) save([...others(), to]);
                };
                dot.addEventListener("pointermove", onMove);
                dot.addEventListener("pointerup", onUp);
            });
            dot.addEventListener("dblclick", () => {
                if (dates.length > 2) save(others());
                else this.setStatus("Compare needs at least two dates.", true);
            });
            dot.addEventListener("keydown", ev => {
                const step = ev.key === "ArrowLeft" ? -1 : ev.key === "ArrowRight" ? 1 : 0;
                if (step) {
                    ev.preventDefault();
                    const d = toDate(iso);
                    const to = ev.shiftKey ? isoDate(new Date(d.getFullYear(), d.getMonth() + step, d.getDate())) : isoOf(dayNo(iso) + step);
                    const clamped = to < range.min ? range.min : to > range.max ? range.max : to;
                    save([...others(), clamped]);
                    const again = this.yearEl.querySelectorAll<HTMLElement>(".at-cmp-tl-dot");
                    Array.from(again).find(x => x.getAttribute("aria-valuetext") === clamped.split("-").reverse().join("."))?.focus();
                } else if ((ev.key === "Delete" || ev.key === "Backspace") && dates.length > 2) {
                    ev.preventDefault();
                    save(others());
                }
            });
            box.append(lab, dot);
        });
        return box;
    }

    /** v1.25: the checkboxes Categories (the rows with the age split), Table and History (the chart); all on by default. */
    private partToggles(state: { categories: boolean; table: boolean; history: boolean }, redraw: () => void): HTMLElement {
        const box = document.createElement("div");
        box.className = "at-parts";
        // v1.36: buttons "Visual 1-3" (on by default) instead of the checkboxes Categories, Table and History
        for (const [key, text, tip] of [["categories", "Visual 1", "The rows with the age split"], ["table", "Visual 2", "The table with the numbers"],
            ["history", "Visual 3", "The bar chart"]] as const) {
            const b = document.createElement("button");
            b.type = "button";
            b.className = "at-toggle" + (state[key] ? " on" : "");
            b.textContent = text;
            b.title = `${tip} (${state[key] ? "click to hide" : "click to show"})`;
            b.setAttribute("aria-pressed", String(state[key]));
            b.addEventListener("click", () => {
                state[key] = !state[key];
                const y = this.yearEl.scrollTop;
                redraw();
                this.yearEl.scrollTop = y;
            });
            box.appendChild(b);
        }
        return box;
    }

    /**
     * The compared numbers (v1.20.1): laid out like the table and the 14-month list, one row per date
     * (newest first) and the numbers across (Total WIP and the Detail values), the change from the date
     * before under each value; with more than two dates a last row with the change from the first to the last date.
     */
    private compareTable(rows: Array<{ label: string; title?: string }>, entries: HistoryEntry[], label: string, first: string, offset: number,
        comments?: Array<string | null>, submitted?: string[], versions?: Array<{ count: number; open: () => void }>, lead?: number[]): HTMLElement {
        const wrap = document.createElement("div");
        // v1.38: Compare dates like Comment history: the full width, Reporting Date as wide as in Visual 1 above.
        // v1.39: there Total WIP and Change come next, as in Visual 1 (`lead`: the widths of those three columns)
        const spread = !comments && lead !== undefined;
        // v1.26: with comments (Comment history) the table spans the width, Month and Total WIP as wide as in the list.
        // v1.29: Compare dates: the table always starts under Age split (the columns share the width there)
        wrap.className = "at-cmp-table-wrap" + (comments || spread ? " full" : offset > 0 ? " full aligned" : "");
        if (offset > 0 && !comments && !spread) wrap.style.paddingLeft = `${offset}px`;
        const t = document.createElement("table");
        t.className = "at-cmp-table";
        // v1.34: the same order as the main table: age buckets, Gross WIP, other values, Net On Account, Total WIP last
        const labels = Array.from(new Set(entries.flatMap(e => e.details.map(d => d.label))))
            .map((l, n) => ({ l, n })).sort((a, b) => Visual.valueRank(a.l) - Visual.valueRank(b.l) || a.n - b.n).map(x => x.l);
        const mainCol = { name: label || "Amount", value: (e: HistoryEntry) => e.amount, main: true };
        const detailCols = labels.map(l => ({ name: l, value: (e: HistoryEntry) => e.details.find(d => d.label === l)?.value ?? null }));
        const cols: Array<{ name: string; value: (e: HistoryEntry) => number | null; main?: boolean; delta?: boolean }> = spread
            ? [mainCol, { name: "Change", value: mainCol.value, delta: true }, ...detailCols]
            : [...detailCols, mainCol];
        const head = t.createTHead().insertRow();
        const th = (text: string, cls = "") => {
            const c = document.createElement("th");
            c.className = cls;
            const span = document.createElement("span");
            span.className = "h-label";
            span.textContent = text;
            c.appendChild(span);
            head.appendChild(c);
        };
        if (spread && lead) {
            const cg = t.appendChild(document.createElement("colgroup"));
            for (let n = 0; n <= cols.length; n++) {
                const c = document.createElement("col");
                if (n < lead.length) c.style.width = `${lead[n]}px`;
                cg.appendChild(c);
            }
        }
        if (comments) {
            const cg = t.appendChild(document.createElement("colgroup"));
            const col = (cls: string) => { const c = document.createElement("col"); c.className = cls; cg.appendChild(c); };
            col("c-first");
            labels.forEach(() => col(""));
            col("");
            col("c-com");
            if (submitted) col("c-by");
        }
        th(first);
        cols.forEach(c => th(c.name, c.delta ? "chg l2" : spread && c.main ? "num l1" : "num"));
        if (comments) th("Comment", "com");
        if (submitted) th("Submitted by", "com");
        const fmt = (v: number) => this.format.format(v, "#,0");
        const chip = (d: number) => {
            const s = document.createElement("span");
            s.className = "at-cmp-chg " + (d > 0 ? "up" : d < 0 ? "down" : "");
            s.textContent = d === 0 ? "0" : `${d > 0 ? "+" : "−"}${fmt(Math.abs(d))}`;
            return s;
        };
        const body = t.createTBody();
        for (let k = entries.length - 1; k >= 0; k--) {
            const e = entries[k], p = k > 0 ? entries[k - 1] : null;
            const tr = body.insertRow();
            const date = tr.insertCell();
            date.textContent = rows[k].label;
            if (rows[k].title) date.title = rows[k].title;
            cols.forEach(c => {
                const td = tr.insertCell();
                const v = c.value(e);
                const pv0 = p ? c.value(p) : null;
                if (c.delta) {
                    // v1.39: the change in Total WIP as in Visual 1 (▲ / ▼)
                    td.className = "chg l2";
                    if (v !== null && pv0 !== null && v !== pv0) {
                        const d = v - pv0;
                        const s = document.createElement("span");
                        s.className = "at-hc-delta " + (d > 0 ? "up" : "down");
                        s.textContent = `${d > 0 ? "\u25B2" : "\u25BC"} ${fmt(Math.abs(d))}`;
                        if (pv0 !== 0) s.title = this.percent(d / Math.abs(pv0));
                        td.appendChild(s);
                    }
                    return;
                }
                td.className = "num" + (c.main ? " main" : "") + (spread && c.main ? " l1" : "");
                const val = document.createElement("div");
                val.textContent = v !== null ? fmt(v) : "–";
                td.appendChild(val);
                // v1.39: in Compare dates the change in Total WIP is in its own column
                if (v !== null && pv0 !== null && !(spread && c.main)) td.appendChild(chip(v - pv0));
            });
            if (comments) {
                const td = tr.insertCell();
                td.className = "com" + (comments[k] === null ? " none" : "");
                td.textContent = comments[k] ?? "No comment submitted";
                const v = versions?.[k];
                if (v && v.count > 0) {
                    const tog = document.createElement("button");
                    tog.type = "button";
                    tog.className = "at-rev-toggle";
                    tog.textContent = `${v.count} earlier version${v.count === 1 ? "" : "s"} \u25B8`;
                    tog.addEventListener("click", v.open);
                    td.append(" ", tog);
                }
            }
            if (submitted) {
                const td = tr.insertCell();
                td.className = "com by";
                td.textContent = submitted[k];
            }
        }
        if (entries.length > 2) {
            const tr = body.insertRow();
            tr.className = "total";
            const name = tr.insertCell();
            name.textContent = "Change";
            name.title = `From ${rows[0].label} to ${rows[rows.length - 1].label}`;
            cols.forEach(c => {
                const td = tr.insertCell();
                td.className = c.delta ? "chg l2" : spread && c.main ? "num l1" : "num";
                const f = c.value(entries[0]), l = c.value(entries[entries.length - 1]);
                if (f === null || l === null) return;
                if (c.delta) {
                    if (l !== f) {
                        const s = document.createElement("span");
                        s.className = "at-hc-delta " + (l > f ? "up" : "down");
                        s.textContent = `${l > f ? "\u25B2" : "\u25BC"} ${fmt(Math.abs(l - f))}`;
                        td.appendChild(s);
                    }
                } else if (!(spread && c.main)) td.appendChild(chip(l - f));
            });
            if (comments) tr.insertCell();
            if (submitted) tr.insertCell();
        }
        wrap.appendChild(t);
        return wrap;
    }

    /** An earlier comment text under its month (v1.22): its report date under Month; the text, who submitted it and who changed or cleared it. */
    /** v1.35: a month's comment texts (newest first) as actions, newest first: a text was Submitted, or Edited
     *  from the text before it; a cleared text also gives a Removed action (by whoever cleared it). */
    private static commentEvents(texts: CommentText[]): CommentEvent[] {
        const events: CommentEvent[] = [];
        const old = [...texts].reverse();
        old.forEach((t, i) => {
            const edited = i > 0 && old[i - 1].end?.kind === "edited";
            events.push({ kind: edited ? "edited" : "submitted", text: t.text, by: t.by, at: t.at, before: edited ? old[i - 1].text : undefined });
            if (t.end?.kind === "removed") events.push({ kind: "removed", text: t.text, by: t.end.by, at: t.end.at });
        });
        return events.reverse();
    }

    /** v1.35: one action in a month's versions: when, what, the comment after it (struck through when removed) and who. */
    private eventRow(grid: HTMLElement, ev: CommentEvent, onMonthRow = false): void {
        const cell = (extra: string) => {
            const c = document.createElement("div");
            c.className = `at-year-cell ${onMonthRow ? "top" : "rev"} ${extra}`;
            grid.appendChild(c);
            return c;
        };
        if (!onMonthRow) cell("mon");
        const when = cell("when");
        if (ev.at) {
            when.textContent = shortDateTime(ev.at);
            when.title = dateTimeText(ev.at);
        }
        const tag = document.createElement("span");
        tag.className = `at-ev ${ev.kind}`;
        tag.textContent = ev.kind === "removed" ? "Removed" : ev.kind === "edited" ? "Edited" : "Submitted";
        cell("act").appendChild(tag);
        const com = cell("com");
        // v1.40: an edit shows the text before it struck through above the new text
        if (ev.before !== undefined) {
            com.classList.add("stacked");
            const old = document.createElement("div");
            old.className = "at-year-text gone at-ev-before";
            old.textContent = ev.before;
            com.appendChild(old);
        }
        const text = document.createElement("div");
        text.className = "at-year-text" + (ev.kind === "removed" ? " gone" : "");
        text.textContent = ev.text;
        com.appendChild(text);
        const who = cell("who");
        who.textContent = ev.by ? ev.by.split("@")[0] : "";
        if (ev.by) who.title = ev.by;
    }


    /** v1.32: a hover column heading: the month, and the date under it ("Nov 26" / "30.11.26"). */
    private static tipName(e: HistoryEntry): string {
        const d = e.snapshotDate ?? new Date(Math.floor(e.month / 100), e.month % 100, 0);
        const iso = isoDate(d);
        return `${shortMonth(e.month)}\n${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(2, 4)}`;
    }

    /** The same for a compared date (YYYY-MM-DD). */
    private static tipNameOf(iso: string): string {
        const m = Number(iso.slice(0, 4)) * 100 + Number(iso.slice(5, 7));
        return `${shortMonth(m)}\n${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(2, 4)}`;
    }

    /** v1.29: "ola · 4 Dec, 13:22" (or "removed …") for the Submitted by column; empty without a comment. */
    private static submittedText(e: HistoryEntry): string {
        // v1.34: a month without a comment (also a cleared one) has nothing in Submitted by
        if (e.removed || e.noComment) return "";
        const parts: string[] = [];
        if (e.by) parts.push(e.by.split("@")[0]);
        if (e.at) parts.push(`${e.removed ? "removed " : ""}${shortDateTime(e.at)}`);
        return parts.join(" \u00B7 ");
    }

    /** The Detail value that is Net On Account (shown left of zero / below zero). */
    private static netValue(details: DetailValue[]): number | null {
        const d = details.find(x => Visual.isNet(x.label));
        // Always drawn on the minus side, also when the report gives it as a positive number
        return d && d.value !== null && d.value !== undefined ? -Math.abs(d.value) : null;
    }

    /** Net On Account by its field name ("Net On Account", "NOA", "a konto"). */
    private static isNet(label: string): boolean {
        return /net\s*on\s*account|^\s*noa\s*$|a\s*konto/i.test(label);
    }

    private static bucketSum(details: DetailValue[], n: number): number {
        return details.slice(0, n).reduce((s, d) => s + Math.max(d.value ?? 0, 0), 0);
    }

    private netColor(): string {
        return this.settings.historyCard.color5.value?.value || "#17414D";
    }

    /** Legend: the age buckets, Net On Account and the amount line. */
    private ageLegend(details: DetailValue[], label: string): HTMLElement | null {
        const n = this.barSegmentCount();
        const colors = this.barColors();
        const names = details.slice(0, n).map(d => d.label);
        const net = details.find(x => Visual.isNet(x.label));
        if (!names.length && !net) return null;
        const lg = document.createElement("div");
        lg.className = "at-year-legend";
        const item = (swatch: HTMLElement, text: string) => {
            const s = document.createElement("span");
            s.append(swatch, document.createTextNode(text));
            lg.appendChild(s);
        };
        names.forEach((name, i) => item(this.swatch(colors[i]), name));
        if (net) item(this.swatch(this.netColor()), net.label);
        const dot = this.swatch("#252423");
        dot.classList.add("dot");
        item(dot, label || "Amount");
        return lg;
    }

    /** A row bar on a shared scale: Net On Account left of the zero line, the buckets right of it. */
    private scaledAgeBar(details: DetailValue[], amount: number | null, negMax: number, posMax: number, label: string, cmp?: TipCompare): HTMLElement | null {
        const n = this.barSegmentCount();
        const colors = this.barColors();
        const net = Math.min(Visual.netValue(details) ?? 0, 0);
        const gross = Visual.bucketSum(details, n);
        if (!gross && !net && !(amount && amount > 0)) return null;
        const track = document.createElement("div");
        track.className = "at-year-track scaled";
        const left = negMax > 0 ? negMax / (negMax + posMax) * 100 : 0;
        const neg = document.createElement("div");
        neg.className = "at-year-neg";
        neg.style.width = `${left}%`;
        if (net < 0) {
            const s = document.createElement("span");
            s.style.width = `${-net / negMax * 100}%`;
            s.style.background = this.netColor();
            neg.appendChild(s);
        }
        const pos = document.createElement("div");
        pos.className = "at-year-pos";
        pos.style.width = `${100 - left}%`;
        const fill = document.createElement("div");
        fill.className = "at-year-fill";
        const width = (gross || Math.max(amount ?? 0, 0)) / posMax * 100;
        fill.style.width = `${Math.max(1, width)}%`;
        if (gross) {
            details.slice(0, n).forEach((d, i) => {
                if ((d.value ?? 0) <= 0) return;
                const s = document.createElement("span");
                s.style.flex = String(d.value);
                s.style.background = colors[i];
                fill.appendChild(s);
            });
        } else {
            fill.classList.add("plain");
        }
        pos.appendChild(fill);
        track.append(neg, pos);
        if (details.length) {
            track.addEventListener("mouseenter", () => this.showBarTip(track, details, n, label, amount, cmp));
            track.addEventListener("mouseleave", () => { this.tipEl.style.display = "none"; });
        }
        return track;
    }

    /** Short amount for chart labels: 585,2M / 412k. */
    private shortAmount(v: number): string {
        const loc = this.host.locale || "nb-NO";
        const a = Math.abs(v);
        if (a >= 1e6) return `${new Intl.NumberFormat(loc, { maximumFractionDigits: 1, minimumFractionDigits: 1 }).format(v / 1e6)}M`;
        if (a >= 1e3) return `${new Intl.NumberFormat(loc, { maximumFractionDigits: 0 }).format(v / 1e3)}k`;
        return new Intl.NumberFormat(loc, { maximumFractionDigits: 0 }).format(v);
    }

    /** Stacked columns per month (buckets up, Net On Account down) with the amount as a dashed line. */
    private drawYearChart(box: HTMLElement, entries: HistoryEntry[], current: number, labels?: string[], tipNames?: string[]): void {
        const n = this.barSegmentCount();
        const colors = this.barColors();
        const pts = entries.map(e => ({
            e,
            buckets: e.details.slice(0, n).map(d => Math.max(d.value ?? 0, 0)),
            net: Math.min(Visual.netValue(e.details) ?? 0, 0),
            amount: e.amount
        }));
        if (!pts.some(p => p.buckets.some(v => v > 0) || p.net < 0 || p.amount !== null)) return;
        const ns = "http://www.w3.org/2000/svg";
        const padX = parseFloat(getComputedStyle(box).paddingLeft) || 0;
        const W = Math.max(240, (box.clientWidth || 640) - padX), H = 210;
        const padL = 8, padR = 8, top = 22, bottom = 34;
        const hi = Math.max(1, ...pts.map(p => Math.max(p.buckets.reduce((s, v) => s + v, 0), p.amount ?? 0)));
        const lo = Math.min(0, ...pts.map(p => Math.min(p.net, p.amount ?? 0)));
        const plotH = H - top - bottom;
        const y = (v: number) => top + (hi - v) / (hi - lo) * plotH;
        // v1.32: at most 150 px a column, so with few dates the first bar starts near the left edge
        const step = Math.min((W - padL - padR) / pts.length, 150);
        // v1.33: with few columns (capped) the first bar starts at the left edge instead of in the middle of its column
        const capped = step < (W - padL - padR) / pts.length;
        const xAt = (i: number) => padL + step * i + (capped ? Math.min(step / 2, 30) : step / 2);
        const bw = Math.min(46, step * 0.62);
        const svg = document.createElementNS(ns, "svg");
        svg.setAttribute("width", String(W));
        svg.setAttribute("height", String(H));
        // v1.25: shrinks with the visual instead of giving a side scroll
        svg.style.maxWidth = "100%";
        svg.style.height = "auto";
        svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
        svg.setAttribute("role", "img");
        svg.setAttribute("aria-label", "Age split and amount per month");
        const el = (tag: string, attrs: Record<string, string | number>, text?: string) => {
            const node = document.createElementNS(ns, tag);
            for (const k in attrs) node.setAttribute(k, String(attrs[k]));
            if (text !== undefined) node.textContent = text;
            svg.appendChild(node);
            return node;
        };
        el("line", { x1: padL, x2: W - padR, y1: y(0), y2: y(0), stroke: "#c8c6c4", "stroke-width": 1 });
        const linePts: string[] = [];
        pts.forEach((p, i) => {
            const cx = xAt(i), x = cx - bw / 2;
            let acc = 0;
            p.buckets.forEach((v, j) => {
                if (v <= 0) return;
                el("rect", { x, y: y(acc + v), width: bw, height: Math.max(0, y(acc) - y(acc + v) - 1), fill: colors[j] });
                acc += v;
            });
            if (p.net < 0) {
                el("rect", { x, y: y(0) + 1, width: bw, height: Math.max(0, y(p.net) - y(0) - 1), fill: this.netColor() });
                el("text", { x: cx, y: y(p.net) + 12, "text-anchor": "middle", "font-size": 10, fill: "#605e5c" }, this.shortAmount(p.net));
            }
            const isNow = p.e.month === current;
            el("text", { x: cx, y: H - 8, "text-anchor": "middle", "font-size": 11, fill: isNow ? "#252423" : "#605e5c", "font-weight": isNow ? 600 : 400 },
                labels?.[i] ?? shortMonth(p.e.month));
            if (p.amount !== null) linePts.push(`${cx},${y(p.amount)}`);
            // hover: the same tooltip as the bars
            const hit = el("rect", { x: cx - step / 2, y: top - 10, width: step, height: plotH + 20, fill: "transparent" }) as SVGRectElement;
            if (p.e.details.length) {
                const pp = i > 0 ? pts[i - 1] : null;
                const names: [string, string] = pp ? [tipNames?.[i] ?? Visual.tipName(p.e), tipNames?.[i - 1] ?? Visual.tipName(pp.e)] : ["", ""];
                hit.addEventListener("mouseenter", () => this.showBarTip(hit as unknown as HTMLElement, p.e.details, n, this.yearData?.label ?? "", p.amount,
                    pp ? { names, details: pp.e.details, amount: pp.amount } : undefined));
                hit.addEventListener("mouseleave", () => { this.tipEl.style.display = "none"; });
            }
        });
        if (linePts.length > 1) el("polyline", { points: linePts.join(" "), fill: "none", stroke: "#252423", "stroke-width": 1.6, "stroke-dasharray": "4 3" });
        pts.forEach((p, i) => {
            if (p.amount === null) return;
            const cx = xAt(i), cy = y(p.amount);
            el("circle", { cx, cy, r: 3, fill: "#252423" });
            // The label above the bar (not inside a bucket when the buckets reach higher than the amount)
            const barTop = y(Math.max(p.buckets.reduce((s, v) => s + v, 0), p.amount));
            const t = el("text", { x: cx, y: Math.min(cy, barTop) - 7, "text-anchor": "middle", "font-size": 10, fill: "#252423" }, this.shortAmount(p.amount));
            t.setAttribute("paint-order", "stroke");
            t.setAttribute("stroke", "#fff");
            t.setAttribute("stroke-width", "3");
        });
        box.appendChild(svg);
    }

    private barSegmentCount(): number {
        return Math.min(Math.max(Math.round(this.settings.historyCard.barSegments.value) || 0, 0), 4);
    }

    private swatch(color: string): HTMLElement {
        const s = document.createElement("span");
        s.className = "at-swatch";
        s.style.background = color;
        return s;
    }

    /**
     * The saved detail values as a thin bar (the first "Breakdown bar values",
     * e.g. the WIP age buckets). Hovering shows every detail value and the amount.
     */
    private breakdownBar(e: HistoryEntry, label: string, previous = false, cmp?: { prev: HistoryEntry; names: [string, string] }): HTMLElement | null {
        const n = this.barSegmentCount();
        const parts = e.details.slice(0, n);
        const total = parts.reduce((s, d) => s + Math.max(d.value ?? 0, 0), 0);
        const net = Math.min(Visual.netValue(e.details) ?? 0, 0);
        if (e.removed || !e.details.length || n === 0 || (total <= 0 && net >= 0)) return null;
        const colors = this.barColors();
        const bar = document.createElement("div");
        bar.className = "at-bar" + (previous ? " prev" : "");
        const fill = document.createElement("div");
        fill.className = "at-bar-fill";
        // Net On Account (negative) first, then a small gap for zero, then the age buckets
        if (net < 0) {
            const s = document.createElement("span");
            s.style.flex = String(-net);
            s.style.background = this.netColor();
            s.className = "net";
            fill.appendChild(s);
        }
        parts.forEach((d, i) => {
            if ((d.value ?? 0) <= 0) return;
            const s = document.createElement("span");
            s.style.flex = String(d.value);
            s.style.background = colors[i];
            fill.appendChild(s);
        });
        bar.appendChild(fill);
        bar.addEventListener("mouseenter", () => this.showBarTip(bar, e.details, n, label, e.amount,
            cmp ? { names: cmp.names, details: cmp.prev.details, amount: cmp.prev.amount } : undefined));
        bar.addEventListener("mouseleave", () => { this.tipEl.style.display = "none"; });
        return bar;
    }

    private showBarTip(anchor: HTMLElement, details: DetailValue[], n: number, label: string, amount: number | null, cmp?: TipCompare): void {
        const tip = this.tipEl;
        const colors = this.barColors();
        tip.replaceChildren();
        // v1.26: with the month before: this month, the month before and the change, in columns
        tip.classList.toggle("cmp", !!cmp);
        const fmt = (v: number | null) => v === null ? "–" : this.format.format(v, "#,0");
        const prevOf = (name: string): number | null => name === (label || "Total") ? cmp?.amount ?? null : cmp?.details.find(d => d.label === name)?.value ?? null;
        if (cmp) {
            const h = document.createElement("div");
            h.className = "at-bar-tip-row head";
            const k = document.createElement("span");
            const cells = [cmp.names[0], cmp.names[1], "Change"].map(t => {
                const c = document.createElement("span");
                c.className = "v";
                c.textContent = t;
                return c;
            });
            h.append(k, ...cells);
            tip.appendChild(h);
        }
        const row = (name: string, value: number | null, color?: string, strong = false) => {
            const r = document.createElement("div");
            r.className = "at-bar-tip-row" + (strong ? " total" : "");
            const k = document.createElement("span");
            if (color) k.appendChild(this.swatch(color));
            k.appendChild(document.createTextNode(name));
            const v = document.createElement("span");
            v.className = "v";
            v.textContent = fmt(value);
            r.append(k, v);
            if (cmp) {
                const pv = prevOf(name);
                const p = document.createElement("span");
                p.className = "v prev";
                p.textContent = fmt(pv);
                const d = document.createElement("span");
                const diff = value !== null && pv !== null ? value - pv : null;
                d.className = "v chg" + (diff ? (diff > 0 ? " up" : " down") : "");
                d.textContent = diff === null ? "–" : diff === 0 ? "0" : `${diff > 0 ? "+" : "\u2212"}${this.format.format(Math.abs(diff), "#,0")}`;
                r.append(p, d);
            }
            tip.appendChild(r);
        };
        const line = () => {
            const hr = document.createElement("div");
            hr.className = "at-bar-tip-line";
            tip.appendChild(hr);
        };
        details.slice(0, n).forEach((d, i) => row(d.label, d.value, colors[i]));
        const rest = details.slice(n);
        if (rest.length) {
            line();
            rest.forEach(d => row(d.label, d.value, Visual.isNet(d.label) ? this.netColor() : undefined));
        }
        if (amount !== null) {
            line();
            row(label || "Total", amount, undefined, true);
        }
        tip.style.display = "";
        const a = anchor.getBoundingClientRect();
        const w = tip.offsetWidth, h = tip.offsetHeight;
        const left = Math.max(4, Math.min(a.left, window.innerWidth - w - 4));
        const below = a.bottom + 6;
        tip.style.left = `${left}px`;
        tip.style.top = `${below + h > window.innerHeight - 4 ? Math.max(4, a.top - h - 6) : below}px`;
    }

    /** Shows or hides toolbar controls per Format › Verktøylinje; a hidden search/filter is cleared. */
    private applyToolbar(): void {
        const tb = this.settings.toolbarCard;
        const shown: Record<string, boolean> = {
            save: tb.showSave.value,
            discard: tb.showDiscard.value,
            download: tb.showDownload.value,
            refresh: tb.showRefresh.value,
            admin: tb.showAdmin.value
        };
        for (const [name, btn] of Object.entries(this.buttons)) btn.style.display = shown[name] === false ? "none" : "";
        if (!tb.showAdmin.value && this.diagEl.querySelector(".at-admin")) this.diagEl.style.display = "none";

        this.searchEl.style.display = tb.showSearch.value ? "" : "none";
        if (!tb.showSearch.value && this.searchEl.value) {
            this.searchEl.value = "";
            this.table.setSearch("");
        }
        this.changedLabel.style.display = tb.showOnlyChanged.value ? "" : "none";
        this.badgeEl.style.display = tb.showStatusDate.value ? "" : "none";
        if (!tb.showOnlyChanged.value && this.changedEl.checked) {
            this.changedEl.checked = false;
            this.table.setOnlyChanged(false);
        }
    }

    private updateFilterOptions(categories: string[]): void {
        const values = [FILTER_ALL, FILTER_NONE, ...categories];
        const current = this.filterEl.value || FILTER_ALL;
        if (Array.from(this.filterEl.options).map(o => o.value).join("|") !== values.join("|")) {
            this.filterEl.replaceChildren(...values.map(v => {
                const o = document.createElement("option");
                o.value = v;
                o.textContent = v === FILTER_ALL ? "All categories" : v === FILTER_NONE ? "No category" : v;
                return o;
            }));
            this.filterEl.value = values.includes(current) ? current : FILTER_ALL;
            this.table.setCategoryFilter(this.filterEl.value);
        }
    }

    private updateButtons(): void {
        const changes = this.model?.changeCount ?? 0;
        this.buttons.save.disabled = this.saving || changes === 0;
        this.buttons.discard.disabled = this.saving || changes === 0;
        this.buttons.download.disabled = !this.model || this.model.isEmpty;
        if (!this.statusEl.textContent || this.statusEl.dataset.auto) {
            const hidden = this.model?.hiddenChangeCount ?? 0;
            this.statusEl.textContent = changes === 0 ? ""
                : `${changes} unsaved change${changes === 1 ? "" : "s"}` + (hidden ? ` (${hidden} in rows filtered out)` : "");
            this.statusEl.dataset.auto = "1";
            this.statusEl.classList.remove("error");
        }
    }

    /** Shows a message in the toolbar; an empty message falls back to the change count. */
    private setStatus(text: string, isError = false): void {
        this.statusEl.textContent = text;
        this.statusEl.title = text;
        this.statusEl.classList.toggle("error", isError);
        if (text) delete this.statusEl.dataset.auto;
        else this.statusEl.dataset.auto = "1";
    }

    private showMessage(text: string): void {
        this.messageEl.textContent = text;
        this.messageEl.style.display = text ? "" : "none";
    }

    private addButton(parent: HTMLElement, icon: string, title: string, onClick: () => void): void {
        const btn = document.createElement("button");
        btn.className = "at-btn";
        btn.title = title;
        btn.setAttribute("aria-label", title);
        const svg = document.createElementNS(SVG_NS, "svg");
        svg.setAttribute("viewBox", "0 0 24 24");
        const path = document.createElementNS(SVG_NS, "path");
        path.setAttribute("d", ICONS[icon]);
        svg.appendChild(path);
        btn.appendChild(svg);
        btn.addEventListener("click", onClick);
        parent.appendChild(btn);
        this.buttons[icon] = btn;
    }
}
