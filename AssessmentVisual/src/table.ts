"use strict";

import { AssessmentModel, Row } from "./model";
import { previousLabel } from "./period";

export interface Column {
    header: string;
    numeric: boolean;
    /** Not shown (row key columns turned off, or details hidden). */
    hidden?: boolean;
    /** Shown after the comment column ("After comment" field). */
    after?: boolean;
    /** A "Detail values" column (grey). */
    detail?: boolean;
    /** A key or info column (the customer); left blank on the later rows of the month view. */
    label?: boolean;
    /** The Month column (v1.25: narrow). */
    month?: boolean;
}

export interface TableOptions {
    columns: Column[];
    categories: string[];
    categoryHeader: string;
    commentHeader: string;
    colorCategories: boolean;
    /** false = comment only, no category column. */
    showCategory: boolean;
    /** Month of the status date (YYYYMM), for the previous-comment label; null without Statusdato. */
    statusMonth: number | null;
    fontSize: number;
    /** Row id -> tooltip for rows the server reported as changed by someone else. */
    conflicts: Map<string, string>;
    /** Sort from the format pane (column index, 1 = ascending, -1 = descending); used until the user clicks a header. */
    defaultSort?: { col: number; dir: 1 | -1 } | null;
    /** Rows can be clicked (history timeline is on). */
    clickable?: boolean;
    /** Month view arrow: "down" on every row (open a customer's months), "up" on the first row (back). */
    drill?: "down" | "up" | null;
}

export interface TableCallbacks {
    onCategory(id: string, value: string | null): void;
    onComment(id: string, value: string | null): void;
    onRevert(id: string): void;
    /** Copy the previous comment into this row's comment. */
    onUsePrevious(id: string): void;
    onSave(): void;
    /** A click on the row outside the input fields (history timeline). */
    onRowClick?(id: string): void;
    /** The ▾ / ▴ arrow by the customer. */
    onDrill?(id: string): void;
}

/** Filter for the category column: all, without category, or one category. */
export const FILTER_ALL = "\u0000all";
export const FILTER_NONE = "\u0000none";

const MAX_RENDERED = 2000;
const CATEGORY_COLORS = ["cat-0", "cat-1", "cat-2", "cat-3", "cat-4", "cat-5"];

type SortKey = { col: number | "category" | "comment"; dir: 1 | -1 } | null;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** The assessment table: read-only data columns plus a category dropdown and a comment field per row. */
export class TableView {
    readonly element: HTMLElement;
    private readonly table: HTMLTableElement;
    private readonly thead: HTMLTableSectionElement;
    private readonly tbody: HTMLTableSectionElement;
    private readonly footer: HTMLElement;
    /** v1.25: widths of the customer columns dragged by the user (column index -> px); kept until the visual reloads. */
    private readonly widths = new Map<number, number>();
    /** Swallows the click that ends a drag, so it does not sort. */
    private dragged = false;

    private model: AssessmentModel | null = null;
    private opts: TableOptions | null = null;
    private sort: SortKey = null;
    /** The user clicked a header: their sort wins over the default until the default changes. */
    private userSorted = false;
    private lastDefault = "";
    private search = "";
    private categoryFilter = FILTER_ALL;
    private onlyChanged = false;
    private readonly rowEls = new Map<string, HTMLTableRowElement>();
    /** Row whose history is shown. */
    private selectedId: string | null = null;

    constructor(parent: HTMLElement, private readonly cb: TableCallbacks) {
        this.element = document.createElement("div");
        this.element.className = "at-scroll";
        this.table = document.createElement("table");
        this.table.className = "at-table";
        this.thead = this.table.createTHead();
        this.tbody = this.table.createTBody();
        this.element.appendChild(this.table);
        this.footer = document.createElement("div");
        this.footer.className = "at-footer";
        this.element.appendChild(this.footer);
        parent.appendChild(this.element);

        this.tbody.addEventListener("keydown", e => this.onKeyDown(e));
        this.tbody.addEventListener("click", e => {
            if (!this.opts?.clickable || !this.cb.onRowClick) return;
            const target = e.target as HTMLElement;
            if (target.closest("input, textarea, select, button, a")) return;
            const id = target.closest("tr")?.dataset.id;
            if (id !== undefined) this.cb.onRowClick(id);
        });
    }

    setSearch(text: string): void {
        this.search = text.trim().toLocaleLowerCase();
        this.renderBody();
    }

    setCategoryFilter(value: string): void {
        this.categoryFilter = value;
        this.renderBody();
    }

    setOnlyChanged(value: boolean): void {
        this.onlyChanged = value;
        this.renderBody();
    }

    render(model: AssessmentModel, opts: TableOptions): void {
        // Keep focus and caret in the comment/category being edited across a data refresh
        const active = document.activeElement as HTMLTextAreaElement | HTMLSelectElement | null;
        const focus = active && this.tbody.contains(active)
            ? { id: active.closest("tr")?.dataset.id, field: active.dataset.field,
                caret: active instanceof HTMLTextAreaElement ? active.selectionStart : null }
            : null;

        const def = opts.defaultSort && opts.defaultSort.col < opts.columns.length ? opts.defaultSort : null;
        const defKey = JSON.stringify(def);
        if (defKey !== this.lastDefault) {
            this.lastDefault = defKey;
            this.userSorted = false;
        }
        if (!this.userSorted) this.sort = def;
        if (typeof this.sort?.col === "number" && this.sort.col >= opts.columns.length) this.sort = null;
        this.model = model;
        this.opts = opts;
        this.table.style.fontSize = `${opts.fontSize}px`;
        this.renderHead();
        this.renderBody();

        if (focus?.id !== undefined) {
            const el = this.rowEls.get(focus.id)?.querySelector<HTMLTextAreaElement | HTMLSelectElement>(`[data-field="${focus.field}"]`);
            if (el) {
                el.focus();
                if (el instanceof HTMLTextAreaElement && focus.caret !== null) el.setSelectionRange(focus.caret, focus.caret);
            }
        }
    }

    /** Marks the row whose history is shown (null = none). */
    setSelected(id: string | null): void {
        if (this.selectedId !== null) this.rowEls.get(this.selectedId)?.classList.remove("selected");
        this.selectedId = id;
        if (id !== null) this.rowEls.get(id)?.classList.add("selected");
    }

    /** Updates the dirty/conflict marks and current values of one row without re-rendering. */
    refreshRow(id: string): void {
        const tr = this.rowEls.get(id);
        if (!tr || !this.model || !this.opts) return;
        this.decorateRow(tr, id);
    }

    focus(): void {
        this.element.focus();
    }

    // ── Rendering ───────────────────────────────────────────────────────────

    /** v1.25: a handle on the right edge of a customer column; drag to widen it (for a screenshot), double-click to reset. */
    private addResizer(th: HTMLTableCellElement, col: number): void {
        const w = this.widths.get(col);
        if (w) TableView.setWidth(th, w);
        const grip = document.createElement("span");
        grip.className = "h-resize";
        grip.title = "Drag to widen the column (double-click: back to normal)";
        grip.addEventListener("click", ev => ev.stopPropagation());
        grip.addEventListener("dblclick", ev => {
            ev.stopPropagation();
            this.widths.delete(col);
            this.renderHead();
            this.renderBody();
        });
        grip.addEventListener("mousedown", ev => {
            ev.preventDefault();
            ev.stopPropagation();
            const x0 = ev.clientX, w0 = th.getBoundingClientRect().width;
            const at = th.cellIndex;
            const move = (m: MouseEvent) => {
                const nw = Math.max(40, Math.round(w0 + m.clientX - x0));
                this.widths.set(col, nw);
                TableView.setWidth(th, nw);
                this.tbody.querySelectorAll("tr").forEach(tr => {
                    const td = (tr as HTMLTableRowElement).cells[at];
                    if (td) TableView.setWidth(td, nw);
                });
            };
            const up = () => {
                document.removeEventListener("mousemove", move);
                document.removeEventListener("mouseup", up);
                this.dragged = true;
                setTimeout(() => { this.dragged = false; }, 0);
            };
            document.addEventListener("mousemove", move);
            document.addEventListener("mouseup", up);
        });
        th.appendChild(grip);
    }

    private static setWidth(el: HTMLElement, w: number): void {
        el.style.width = el.style.minWidth = el.style.maxWidth = `${w}px`;
    }

    private renderHead(): void {
        const opts = this.opts;
        this.thead.replaceChildren();
        const tr = this.thead.insertRow();
        const add = (text: string, key: number | "category" | "comment", cls: string, first: 1 | -1 = 1) => {
            const th = document.createElement("th");
            th.className = cls;
            // In a span, so a long header wraps over two lines instead of widening the column
            const label = document.createElement("span");
            label.className = "h-label";
            label.textContent = text;
            th.appendChild(label);
            th.title = `${text} (click to sort)`;
            if (this.sort?.col === key) th.classList.add(this.sort.dir === 1 ? "sort-asc" : "sort-desc");
            if (typeof key === "number" && opts.columns[key]?.label && !opts.columns[key]?.numeric) this.addResizer(th, key);
            th.addEventListener("click", () => {
                if (this.dragged) {
                    this.dragged = false;
                    return;
                }
                // Numbers: highest first on the first click; text: A-Z first; the third click clears
                this.sort = this.sort?.col !== key ? { col: key, dir: first }
                    : this.sort.dir === first ? { col: key, dir: first === 1 ? -1 : 1 } : null;
                this.userSorted = true;
                this.renderHead();
                this.renderBody();
            });
            tr.appendChild(th);
        };
        const column = (c: Column, i: number) => add(c.header, i, (c.numeric ? "h-num" : "h-text") + (c.detail ? " h-detail" : "") + (c.month ? " h-month" : ""), c.numeric ? -1 : 1);
        opts.columns.forEach((c, i) => { if (!c.hidden && !c.after) column(c, i); });
        if (opts.showCategory) add(opts.categoryHeader || "Category", "category", "h-category");
        add(opts.commentHeader || "Comment", "comment", "h-comment");
        opts.columns.forEach((c, i) => { if (!c.hidden && c.after) column(c, i); });
    }

    /** Rows after search, filters and sorting - what the user sees (also used by the export). */
    visibleRows(): Row[] {
        const model = this.model;
        if (!model || !this.opts) return [];
        let rows = model.rows.filter(r => {
            if (this.onlyChanged && !model.isDirty(r.id)) return false;
            const cat = model.category(r.id);
            if (this.categoryFilter === FILTER_NONE && cat !== null) return false;
            if (this.categoryFilter !== FILTER_ALL && this.categoryFilter !== FILTER_NONE && cat !== this.categoryFilter) return false;
            if (this.search) {
                const hay = (r.cells.join(" ") + " " + (cat ?? "") + " " + (model.comment(r.id) ?? "")).toLocaleLowerCase();
                if (!hay.includes(this.search)) return false;
            }
            return true;
        });
        const sort = this.sort;
        if (sort) {
            const order = this.opts.categories;
            const value = (r: Row): string | number | null =>
                sort.col === "category" ? (model.category(r.id) === null ? null : indexOrEnd(order, model.category(r.id)))
                    : sort.col === "comment" ? model.comment(r.id)
                        : r.sort[sort.col];
            const blank = (v: string | number | null) => v === null || v === "";
            rows = rows.slice().sort((a, b) => {
                const va = value(a), vb = value(b);
                // Blanks last in both directions
                if (blank(va) || blank(vb)) return blank(va) === blank(vb) ? 0 : blank(va) ? 1 : -1;
                return compare(va, vb) * sort.dir;
            });
        }
        return rows;
    }

    private renderBody(): void {
        if (!this.model || !this.opts) return;
        const rows = this.visibleRows();
        this.rowEls.clear();
        const frag = document.createDocumentFragment();
        rows.slice(0, MAX_RENDERED).forEach((r, n) => frag.appendChild(this.buildRow(r, n)));
        this.tbody.replaceChildren(frag);
        // Comment fields grow with their lines (needs the layout, so after they are in the page)
        this.tbody.querySelectorAll<HTMLTextAreaElement>("textarea[data-field=comment]").forEach(fitHeight);

        // v1.24: no "N rows" line, only the note when rows are left out
        const parts: string[] = [];
        if (rows.length > MAX_RENDERED) parts.push(`showing the first ${MAX_RENDERED} – filter to see the rest`);
        this.footer.textContent = parts.join(" · ");
        this.footer.style.display = parts.length ? "" : "none";
    }

    private buildRow(r: Row, n = 0): HTMLTableRowElement {
        const opts = this.opts;
        const tr = document.createElement("tr");
        tr.dataset.id = r.id;
        // Month view: the customer is named on the first row only
        if (opts.drill === "up" && n > 0) tr.classList.add("repeat");
        let arrow = opts.drill === "down" || (opts.drill === "up" && n === 0);

        const cell = (i: number) => {
            const c = opts.columns[i];
            const td = tr.insertCell();
            td.className = (c?.numeric ? "c-num" : "c-text") + (c?.detail ? " c-detail" : "") + (c?.after ? " c-after" : "")
                + (c?.label ? " c-label" : "") + (c?.month ? " c-month" : "");
            td.textContent = r.cells[i];
            td.title = r.cells[i];
            const w = this.widths.get(i);
            if (w) TableView.setWidth(td, w);
            if (arrow) {
                arrow = false;
                const up = opts.drill === "up";
                const b = document.createElement("button");
                b.type = "button";
                b.className = "at-drill";
                b.textContent = up ? "\u25B4" : "\u25BE";
                b.title = up ? "Back to all customers" : "Show every month of this customer";
                b.setAttribute("aria-label", b.title);
                b.addEventListener("click", () => this.cb.onDrill?.(r.id));
                td.prepend(b);
            }
        };
        r.cells.forEach((_, i) => { if (!opts.columns[i]?.hidden && !opts.columns[i]?.after) cell(i); });

        if (opts.showCategory) {
            const catTd = tr.insertCell();
            catTd.className = "c-category";
            const select = document.createElement("select");
            select.dataset.field = "category";
            select.setAttribute("aria-label", opts.categoryHeader || "Category");
            select.addEventListener("change", () => {
                this.cb.onCategory(r.id, select.value || null);
            });
            catTd.appendChild(select);
        }

        const comTd = tr.insertCell();
        comTd.className = "c-comment";
        // A text area that grows: Alt+Enter (or a pasted line break) gives a new line; Enter still goes to the next row
        const input = document.createElement("textarea");
        input.rows = 1;
        input.maxLength = 2000;
        input.dataset.field = "comment";
        input.placeholder = "–";
        input.setAttribute("aria-label", opts.commentHeader || "Comment");
        input.addEventListener("input", () => {
            fitHeight(input);
            this.cb.onComment(r.id, input.value);
        });
        const wrap = document.createElement("div");
        wrap.className = "at-cmt";
        wrap.appendChild(input);
        if (r.previous) {
            const use = document.createElement("button");
            use.type = "button";
            use.className = "at-use";
            use.textContent = "Use";
            use.title = "Copy the previous comment (Ctrl+Enter in the field)";
            use.addEventListener("click", () => {
                this.usePrevious(r.id, input);
                input.focus();
            });
            wrap.appendChild(use);
        }
        comTd.appendChild(wrap);
        r.cells.forEach((_, i) => { if (!opts.columns[i]?.hidden && opts.columns[i]?.after) cell(i); });

        this.rowEls.set(r.id, tr);
        this.decorateRow(tr, r.id);
        return tr;
    }

    private decorateRow(tr: HTMLTableRowElement, id: string): void {
        const model = this.model, opts = this.opts;
        const row = model.row(id);
        const cat = model.category(id);
        const com = model.comment(id) ?? "";
        const dirty = model.isDirty(id);
        const conflict = opts.conflicts.get(id);

        const select = tr.querySelector("select");
        if (select) this.decorateCategory(select, cat);

        const input = tr.querySelector<HTMLTextAreaElement>("textarea[data-field=comment]");
        if (input.value !== com && document.activeElement !== input) {
            input.value = com;
            fitHeight(input);
        }
        const hint = row?.previous ? previousLabel(row.previous, opts.statusMonth) : "";
        input.placeholder = hint || "–";
        input.title = com || hint;
        const use = tr.querySelector<HTMLElement>(".at-use");
        if (use) use.style.display = com ? "none" : "";

        const catChanged = dirty && cat !== row?.category;
        const comChanged = dirty && (model.comment(id) ?? null) !== row?.comment;
        tr.querySelector(".c-category")?.classList.toggle("dirty", catChanged);
        tr.querySelector(".c-comment")?.classList.toggle("dirty", comChanged);
        tr.classList.toggle("conflict", !!conflict);
        tr.classList.toggle("selected", id === this.selectedId);
        tr.classList.toggle("clickable", !!opts.clickable);
        tr.title = conflict ?? (dirty ? "Unsaved change (Esc in the field reverts the row)" : "");
    }

    private decorateCategory(select: HTMLSelectElement, cat: string | null): void {
        const opts = this.opts;
        const options = [""].concat(opts.categories);
        // A stored category no longer in the list is still shown (marked), so it is not silently lost
        if (cat !== null && !opts.categories.includes(cat)) options.push(cat);
        if (select.options.length !== options.length || Array.from(select.options).some((o, i) => o.value !== options[i])) {
            select.replaceChildren(...options.map(v => {
                const o = document.createElement("option");
                o.value = v;
                o.textContent = v === "" ? "–" : opts.categories.includes(v) ? v : `${v} (retired)`;
                return o;
            }));
        }
        select.value = cat ?? "";
        select.className = "cat-select";
        if (opts.colorCategories && cat !== null) {
            const i = opts.categories.indexOf(cat);
            select.classList.add(i >= 0 ? CATEGORY_COLORS[i % CATEGORY_COLORS.length] : "cat-unknown");
        }
    }

    /** Copies the previous comment; the field is written directly since decorateRow leaves a focused field alone. */
    private usePrevious(id: string, input: HTMLTextAreaElement): void {
        this.cb.onUsePrevious(id);
        input.value = this.model?.comment(id) ?? "";
        fitHeight(input);
        input.setSelectionRange(input.value.length, input.value.length);
    }

    // ── Keyboard ────────────────────────────────────────────────────────────

    private onKeyDown(e: KeyboardEvent): void {
        const el = e.target as HTMLElement;
        const field = el.dataset.field;
        const tr = el.closest("tr");
        if (!field || !tr) return;

        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
            e.preventDefault();
            this.cb.onSave();
            return;
        }
        if (field === "comment" && e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            if (!(el as HTMLTextAreaElement).value) this.usePrevious(tr.dataset.id, el as HTMLTextAreaElement);
            return;
        }
        // Alt+Enter: new line in the comment (as in Excel)
        if (field === "comment" && e.key === "Enter" && e.altKey && el instanceof HTMLTextAreaElement) {
            e.preventDefault();
            el.setRangeText("\n", el.selectionStart, el.selectionEnd, "end");
            el.dispatchEvent(new Event("input", { bubbles: true }));
            return;
        }
        if (e.key === "Escape") {
            e.preventDefault();
            this.cb.onRevert(tr.dataset.id);
            return;
        }
        // Enter / arrows move between rows in the same column (arrows only in the comment field)
        // In a comment with several lines the arrows first move between its lines
        const area = el instanceof HTMLTextAreaElement ? el : null;
        const onFirstLine = !area || !area.value.slice(0, area.selectionStart).includes("\n");
        const onLastLine = !area || !area.value.slice(area.selectionEnd).includes("\n");
        const down = (e.key === "Enter" && !e.shiftKey) || (field === "comment" && e.key === "ArrowDown" && onLastLine);
        const up = (e.key === "Enter" && e.shiftKey) || (field === "comment" && e.key === "ArrowUp" && onFirstLine);
        if (!down && !up) return;
        const next = (down ? tr.nextElementSibling : tr.previousElementSibling) as HTMLTableRowElement | null;
        const target = next?.querySelector<HTMLElement>(`[data-field="${field}"]`);
        if (target) {
            e.preventDefault();
            target.focus();
            if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) target.select();
        }
    }
}

/** Height of a comment field to fit its lines (one line when empty). */
function fitHeight(el: HTMLTextAreaElement): void {
    // Empty: one line (the grey hint must not make the row taller)
    el.style.height = "auto";
    if (el.value && el.scrollHeight > 0) el.style.height = `${el.scrollHeight + 2}px`;
    else el.style.height = "";
}

function indexOrEnd(list: string[], v: string): number {
    const i = list.indexOf(v);
    return i >= 0 ? i : list.length;
}

/** Blanks last, numbers numerically, text with natural ordering. */
function compare(a: string | number | null, b: string | number | null): number {
    if (a === null || a === "") return b === null || b === "" ? 0 : 1;
    if (b === null || b === "") return -1;
    if (typeof a === "number" && typeof b === "number") return a - b;
    return collator.compare(String(a), String(b));
}
