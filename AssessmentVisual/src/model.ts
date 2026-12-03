"use strict";

/**
 * Assessment model: one row per key (1-3 key values) with two editable
 * fields, category and comment. Edits are kept separately from the stored
 * values, together with the stored values the user started from ("original"),
 * so the server can detect that someone else changed the row in between.
 * An empty category/comment is null; both null means "no assessment" (the
 * database row is deleted).
 *
 * This module has no Power BI dependencies so it can be tested in plain Node.
 */

import { Previous } from "./period";

export type Text = string | null;

/** One of the "Detail values" at the time of the comment (e.g. Gross WIP 0-30 Days). */
export interface DetailValue {
    label: string;
    value: number | null;
}

/** One row from the data view, already normalised. */
export interface SourceRow {
    keys: string[];
    /** Display text for every visible column except category/comment. */
    cells: string[];
    /** Values to sort the visible columns by (same order as cells). */
    sort: Array<string | number | null>;
    /** Unformatted values of the visible columns, for the Excel export. */
    raw?: Array<string | number | boolean | Date | null>;
    category: Text;
    comment: Text;
    /** Snapshot amount (the "Snapshot-beløp" field); undefined when the field is not in use. */
    amount?: number | null;
    /** Status date of the snapshot (YYYY-MM-DD, the "Statusdato" field); undefined when not in use. */
    snapshotDate?: string | null;
    /** The "Detail values" columns; undefined when the field is not in use. */
    details?: DetailValue[];
    /** Latest earlier comment (the "Forrige kommentar" field), shown as a hint in an empty comment. */
    previous?: Previous | null;
}

export interface Row extends SourceRow {
    id: string;
}

export interface Edit {
    category: Text;
    comment: Text;
    originalCategory: Text;
    originalComment: Text;
}

export interface RowChange {
    keys: string[];
    category: Text;
    comment: Text;
    originalCategory: Text;
    originalComment: Text;
    /** The amount the user saw when saving; only sent when the Snapshot-beløp field is in use. */
    amount?: number | null;
    /** Status date the amount belongs to (YYYY-MM-DD); only sent when the Statusdato field is in use. */
    snapshotDate?: string | null;
    /** The detail values the user saw; only sent when the Detail values field is in use. */
    details?: DetailValue[];
}

export interface SavePayload {
    batchId: string;
    /** USERPRINCIPALNAME() from the report, for the audit trail (not authentication). */
    user: string | null;
    context: string;
    rows: RowChange[];
}

const SEP = "\u001f";

interface Snapshot {
    amount: number | null | undefined;
    date: string | null | undefined;
    details: DetailValue[] | undefined;
}

export function rowId(keys: string[]): string {
    return keys.join(SEP);
}

/** Trims; empty text becomes null. */
export function norm(v: string | null | undefined): Text {
    const t = (v ?? "").trim();
    return t === "" ? null : t;
}

/** Parses the category list from the format pane ("A; B; C" or one per line). */
export function parseCategories(text: string): string[] {
    const out: string[] = [];
    for (const part of (text ?? "").split(/[;\n]/)) {
        const t = part.trim();
        if (t && !out.includes(t)) out.push(t);
    }
    return out;
}

/** A row this user saved: the values sent and the values the user started from. */
export interface SavedValue {
    category: Text;
    comment: Text;
    originalCategory: Text;
    originalComment: Text;
}

/**
 * Keeps saved values on screen until the report data catches up. The data
 * can lag behind the database (Import mode, or a refresh that has not run
 * yet). While a row in the data still shows what the user started from, the
 * saved values are shown instead. Once the data shows anything else (the
 * saved values, or a later change by someone else), the entry is dropped.
 * Changes `source` in place; returns how many rows were overlaid.
 */
export function applySaved(source: SourceRow[], saved: Map<string, SavedValue>): number {
    let applied = 0;
    const stale = new Set<string>();
    for (const s of source) {
        const id = rowId(s.keys);
        const v = saved.get(id);
        if (!v) continue;
        if (stale.has(id) || (norm(s.category) === v.originalCategory && norm(s.comment) === v.originalComment)) {
            stale.add(id);
            s.category = v.category;
            s.comment = v.comment;
            applied++;
        } else {
            saved.delete(id);
        }
    }
    return applied;
}

export class AssessmentModel {
    readonly rows: Row[] = [];
    private readonly byId = new Map<string, Row>();
    private edits = new Map<string, Edit>();
    /** Keys of edits by id, so edits for rows outside the current filter can still be saved. */
    private editKeys = new Map<string, string[]>();
    /** Snapshot amount and date of edited rows, for rows that are later filtered away. */
    private editSnapshots = new Map<string, Snapshot>();

    constructor(source: SourceRow[]) {
        for (const s of source) {
            const id = rowId(s.keys);
            const existing = this.byId.get(id);
            if (existing) {
                // Same key twice (e.g. a details column with several values): keep the first, but a stored value wins over blank
                existing.category ??= norm(s.category);
                existing.comment ??= norm(s.comment);
                existing.previous ??= s.previous;
                continue;
            }
            const row: Row = { ...s, id, category: norm(s.category), comment: norm(s.comment) };
            this.rows.push(row);
            this.byId.set(id, row);
        }
    }

    get isEmpty(): boolean { return this.rows.length === 0; }
    get changeCount(): number { return this.edits.size; }
    /** Unsaved edits on rows that are not in the current data (filtered away). */
    get hiddenChangeCount(): number {
        let n = 0;
        this.edits.forEach((_, id) => { if (!this.byId.has(id)) n++; });
        return n;
    }

    row(id: string): Row | undefined { return this.byId.get(id); }
    isDirty(id: string): boolean { return this.edits.has(id); }

    category(id: string): Text {
        const e = this.edits.get(id);
        return e ? e.category : this.byId.get(id)?.category ?? null;
    }

    comment(id: string): Text {
        const e = this.edits.get(id);
        return e ? e.comment : this.byId.get(id)?.comment ?? null;
    }

    setCategory(id: string, value: string | null): void {
        this.set(id, norm(value), this.comment(id));
    }

    setComment(id: string, value: string | null): void {
        this.set(id, this.category(id), norm(value));
    }

    private set(id: string, category: Text, comment: Text): void {
        const row = this.byId.get(id);
        if (!row) return;
        const e = this.edits.get(id);
        const origCat = e ? e.originalCategory : row.category;
        const origCom = e ? e.originalComment : row.comment;
        if (category === origCat && comment === origCom) {
            this.revert(id);
        } else {
            this.edits.set(id, { category, comment, originalCategory: origCat, originalComment: origCom });
            this.editKeys.set(id, row.keys);
            this.editSnapshots.set(id, { amount: row.amount, date: row.snapshotDate, details: row.details });
        }
    }

    /** The date picked for a row (month view): saved as its snapshot date. */
    setSnapshotDate(id: string, date: string): void {
        const row = this.byId.get(id);
        if (row) row.snapshotDate = date;
        const kept = this.editSnapshots.get(id);
        if (kept) kept.date = date;
    }

    /** Current snapshot: from the row when it is in the data, else the values when it was edited. */
    private snapshotOf(id: string): Snapshot {
        const row = this.byId.get(id);
        const kept = this.editSnapshots.get(id) ?? { amount: undefined, date: undefined, details: undefined };
        return {
            amount: row && row.amount !== undefined ? row.amount : kept.amount,
            date: row && row.snapshotDate !== undefined ? row.snapshotDate : kept.date,
            details: row && row.details !== undefined ? row.details : kept.details
        };
    }

    /** Reverts one row to its stored values. */
    revert(id: string): void {
        this.edits.delete(id);
        this.editKeys.delete(id);
        this.editSnapshots.delete(id);
    }

    discard(): void {
        this.edits.clear();
        this.editKeys.clear();
        this.editSnapshots.clear();
    }

    /** After a successful save: the edited values become the stored values, so the table keeps showing them. */
    markSaved(): void {
        this.edits.forEach((e, id) => {
            const row = this.byId.get(id);
            if (!row) return;
            row.category = e.category;
            row.comment = e.comment;
        });
        this.discard();
    }

    /**
     * Keeps unsaved edits across a data refresh. Rows in `rebase` (reported as
     * conflicts) take the fresh stored values as their original, so saving
     * again deliberately overwrites the other user's change - but only in the
     * field(s) this user edited; the other field keeps the new stored value. Edits that now
     * equal the stored values are dropped.
     */
    carryEditsFrom(prev: AssessmentModel, rebase: Set<string> = new Set()): void {
        prev.edits.forEach((e, id) => {
            const row = this.byId.get(id);
            const edit = { ...e };
            if (row && rebase.has(id)) {
                // Fields the user did not touch take the other user's value; touched fields keep the user's
                if (e.category === e.originalCategory) edit.category = row.category;
                if (e.comment === e.originalComment) edit.comment = row.comment;
                edit.originalCategory = row.category;
                edit.originalComment = row.comment;
            }
            if (row && edit.category === row.category && edit.comment === row.comment) return;
            this.edits.set(id, edit);
            this.editKeys.set(id, prev.editKeys.get(id));
            this.editSnapshots.set(id, prev.snapshotOf(id));
        });
    }

    buildPayload(batchId: string, context: string, user: string | null): SavePayload {
        const rows: RowChange[] = [];
        this.edits.forEach((e, id) => {
            const change: RowChange = { keys: this.editKeys.get(id), ...e };
            const snap = this.snapshotOf(id);
            if (snap.amount !== undefined) change.amount = snap.amount;
            if (snap.date !== undefined) change.snapshotDate = snap.date;
            if (snap.details !== undefined) change.details = snap.details;
            rows.push(change);
        });
        return { batchId, user, context, rows };
    }

    /** Serialised edits, used to detect whether a retried save is unchanged. */
    snapshot(): string {
        return JSON.stringify(Array.from(this.edits.entries()));
    }
}
