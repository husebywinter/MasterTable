"use strict";

/**
 * The Historikk field: the customer's comments per month as they are now in
 * dbo.DriftOppdragComment (one row per month), sent by the [Historikk]
 * measure as one text value:
 *
 *   month ␟ modifiedAt ␟ modifiedBy ␟ amount ␟ category ␟ snapshotDate ␟ details ␟ comment ␞ next month …
 *
 * snapshotDate (YYYY-MM-DD, the report date when the comment was saved) came
 * in v1.4.1, details (JSON list of the detail values, see parseDetails) in
 * v1.9; the older measures without them are still read.
 *
 * ␞ (U+241E) separates months and ␟ (U+241F) fields: printable symbols that
 * do not occur in normal comments. No Power BI dependencies.
 */

import { parseIsoDateTime } from "./format";
import { DetailValue } from "./model";

export const ROW_SEP = "␞";
export const FIELD_SEP = "␟";

export interface HistoryEntry {
    /** YYYYMM */
    month: number;
    at: Date | null;
    by: string | null;
    amount: number | null;
    category: string | null;
    /** Report date when the comment was saved (SnapshotDate). */
    snapshotDate: Date | null;
    /** The detail values when the comment was saved (empty when not saved). */
    details: DetailValue[];
    comment: string | null;
    /** Change in amount from the month before (when both have an amount). */
    delta: number | null;
    /** The newest month. */
    latest: boolean;
    /** The month's comment has been cleared (only known from the Revisions field). */
    removed?: boolean;
    /** snapshotDate was missing and is the last day of the month (see fillReportDates). */
    assumedDate?: boolean;
    /** v1.43: Compare: the day's values have not arrived (yet), so these are the month's. */
    monthFallback?: boolean;
    /** No comment for the month: amount and details are the report's values (Period field). */
    noComment?: boolean;
    /** After the month shown in the table (later this year, Period field). */
    future?: boolean;
}

/** The report's values for one customer and month (Period field). */
/**
 * The Daily values field (v1.20): the days of the row's month,
 *   2026-10-15 ␟ amount ␟ detail 1 ␟ detail 2 … ␞ 2026-10-16 ␟ …
 * the details in the order of the Detail values fields (`labels`). Days without an amount are skipped.
 */
export function parseDaily(v: unknown, labels: string[]): Map<string, MonthValue> {
    const out = new Map<string, MonthValue>();
    if (typeof v !== "string" || !v.trim()) return out;
    const num = (s: string | undefined) => {
        const t = (s ?? "").trim().replace(",", ".");
        const n = t === "" ? NaN : Number(t);
        return Number.isFinite(n) ? n : null;
    };
    for (const part of v.split(ROW_SEP)) {
        const f = part.split(FIELD_SEP);
        const iso = (f[0] ?? "").trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) continue;
        const amount = num(f[1]);
        if (amount === null) continue;
        const [y, m, d] = iso.split("-").map(Number);
        out.set(iso, { amount, details: labels.map((label, k) => ({ label, value: num(f[k + 2]) })), date: new Date(y, m - 1, d) });
    }
    return out;
}

export interface MonthValue {
    amount: number | null;
    details: DetailValue[];
    /** Report date of the month (Statusdato). */
    date: Date | null;
}

const text = (s: string | undefined) => (s ?? "").trim() || null;

/** "142500", "142500,5" or "142 500" -> number; anything else -> null. */
function amount(s: string | undefined): number | null {
    const t = (s ?? "").replace(/[\s ]/g, "").replace(",", ".");
    if (!t) return null;
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
}

/** "2026-11-30" -> local date, or null. */
function parseDate(s: string | undefined): Date | null {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((s ?? "").trim());
    return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
}

/** A details field: empty, or a JSON list starting with "[". */
const isDetails = (s: string | undefined) => {
    const t = (s ?? "").trim();
    return t === "" || (t.startsWith("[") && t.endsWith("]"));
};

/**
 * DetailsAtComment: [{"label":"Gross WIP 0-30 Days","value":770000}, …].
 * Anything that is not such a list gives an empty list.
 */
export function parseDetails(s: string | undefined | null): DetailValue[] {
    const t = (s ?? "").trim();
    if (!t) return [];
    try {
        const v: unknown = JSON.parse(t);
        if (!Array.isArray(v)) return [];
        return v
            .filter((x): x is { label: unknown; value: unknown } => !!x && typeof x === "object")
            .filter(x => typeof x.label === "string" && x.label.trim() !== "")
            .map(x => ({ label: String(x.label), value: typeof x.value === "number" && Number.isFinite(x.value) ? x.value : null }));
    } catch {
        return [];
    }
}

/** "Nov 26" */
export function shortMonth(key: number): string {
    return `${SHORT[(key % 100) - 1]} ${String(Math.floor(key / 100) % 100).padStart(2, "0")}`;
}

const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Oldest to newest, at most `max` (the newest). Months without month key or content are skipped. */
export function parseHistory(v: unknown, max = 12): HistoryEntry[] {
    if (typeof v !== "string" || !v.trim()) return [];
    const byMonth = new Map<number, HistoryEntry>();
    for (const part of v.split(ROW_SEP)) {
        const f = part.split(FIELD_SEP);
        const month = Number((f[0] ?? "").trim());
        if (!/^\d{6}$/.test(String(month)) || month % 100 < 1 || month % 100 > 12) continue;
        // v1.4.1 measure: 7 fields, the 6th a date or empty; v1.9: 8 fields, the 7th the details
        const hasDate = f.length >= 7 && /^(\d{4}-\d{2}-\d{2})?$/.test((f[5] ?? "").trim());
        const hasDetails = hasDate && f.length >= 8 && isDetails(f[6]);
        const first = hasDetails ? 7 : hasDate ? 6 : 5;
        const entry: HistoryEntry = {
            month,
            at: parseIsoDateTime((f[1] ?? "").trim()),
            by: text(f[2]),
            amount: amount(f[3]),
            category: text(f[4]),
            snapshotDate: hasDate ? parseDate(f[5]) : null,
            details: hasDetails ? parseDetails(f[6]) : [],
            // The comment is last, so a separator inside it cannot shift the other fields
            comment: text(f.slice(first).join(FIELD_SEP)),
            delta: null,
            latest: false,
            removed: false
        };
        if (entry.category === null && entry.comment === null) continue;
        byMonth.set(month, entry);
    }
    const all = Array.from(byMonth.values()).sort((a, b) => a.month - b.month);
    for (let i = 1; i < all.length; i++) {
        const prev = all[i - 1].amount, cur = all[i].amount;
        if (prev !== null && cur !== null) all[i].delta = cur - prev;
    }
    if (all.length) all[all.length - 1].latest = true;
    const n = Math.min(Math.max(Math.round(max) || 12, 1), 36);
    return all.slice(-n);
}

/**
 * The Revisions field: every version of the customer's comments, from the
 * [Revisjoner] measure over vw_DriftOppdragCommentHistory:
 *
 *   month ␟ validFrom ␟ validTo ␟ modifiedBy ␟ amount ␟ isRemoval ␟ snapshotDate ␟ category ␟ details ␟ comment ␞ …
 *
 * snapshotDate came in v1.6.1 and details in v1.9; older measures are still read.
 */
export interface Revision {
    at: Date | null;
    by: string | null;
    amount: number | null;
    /** Report date the version was written against (SnapshotDate). */
    snapshotDate: Date | null;
    category: string | null;
    /** The detail values when the version was saved (empty when not saved). */
    details: DetailValue[];
    comment: string | null;
    /** The comment was cleared at `at` (by `by` when known). */
    removed: boolean;
}

/** Valid-to of the current version is 9999-12-31. */
const isOpen = (d: Date | null) => !d || d.getFullYear() >= 9999;

/** Revisions per month, newest first. */
export function parseRevisions(v: unknown): Map<number, Revision[]> {
    const out = new Map<number, Revision[]>();
    if (typeof v !== "string" || !v.trim()) return out;
    type Version = { from: Date | null; to: Date | null; by: string | null; amount: number | null; removal: boolean; snapshotDate: Date | null; category: string | null; details: DetailValue[]; comment: string | null };
    const byMonth = new Map<number, Version[]>();
    for (const part of v.split(ROW_SEP)) {
        const f = part.split(FIELD_SEP);
        const month = Number((f[0] ?? "").trim());
        if (!/^\d{6}$/.test(String(month)) || month % 100 < 1 || month % 100 > 12) continue;
        const list = byMonth.get(month) ?? [];
        // v1.6.1 measure: 9 fields, the 7th a date or empty
        const d = f.length >= 9 && /^(\d{4}-\d{2}-\d{2})?$/.test((f[6] ?? "").trim()) ? 1 : 0;
        // v1.9 measure: 10 fields, the 9th the details
        const x = d && f.length >= 10 && isDetails(f[8]) ? 1 : 0;
        list.push({
            from: parseIsoDateTime((f[1] ?? "").trim()),
            to: parseIsoDateTime((f[2] ?? "").trim()),
            by: text(f[3]),
            amount: amount(f[4]),
            removal: /^(1|true)$/i.test((f[5] ?? "").trim()),
            snapshotDate: d ? parseDate(f[6]) : null,
            category: text(f[6 + d]),
            details: x ? parseDetails(f[8]) : [],
            comment: text(f.slice(7 + d + x).join(FIELD_SEP))
        });
        byMonth.set(month, list);
    }
    const time = (d: Date | null) => d?.getTime() ?? 0;
    byMonth.forEach((list, month) => {
        list.sort((a, b) => time(a.from) - time(b.from) || time(a.to) - time(b.to));
        const revs: Revision[] = [];
        list.forEach((r, i) => {
            if (r.removal) {
                revs.push({ at: r.from, by: r.by, amount: r.amount, snapshotDate: null, category: null, details: [], comment: null, removed: true });
                return;
            }
            revs.push({ at: r.from, by: r.by, amount: r.amount, snapshotDate: r.snapshotDate, category: r.category, details: r.details, comment: r.comment, removed: false });
            // Ended without a next version (rows cleared before the delete-stamp existed): removed, by unknown
            const next = list[i + 1];
            if (!isOpen(r.to) && !(next && time(next.from) === time(r.to))) {
                revs.push({ at: r.to, by: null, amount: null, snapshotDate: null, category: null, details: [], comment: null, removed: true });
            }
        });
        out.set(month, revs.reverse());
    });
    return out;
}

/**
 * Adds months whose comment was cleared (they are gone from the Historikk
 * field, but their versions are in Revisions), so their revisions can still
 * be opened. Keeps the newest `max` months; "latest" moves to the newest.
 */
export function withRemoved(entries: HistoryEntry[], revisions: Map<number, Revision[]>, max = 12): HistoryEntry[] {
    const months = new Set(entries.map(e => e.month));
    const all = entries.map(e => ({ ...e, latest: false }));
    revisions.forEach((revs, month) => {
        const last = revs[0];
        if (months.has(month) || !last?.removed) return;
        const before = revs.find(r => !r.removed);
        all.push({ month, at: last.at, by: last.by, amount: null, category: null, snapshotDate: before?.snapshotDate ?? null, details: [], comment: null, delta: null, latest: false, removed: true });
    });
    all.sort((a, b) => a.month - b.month);
    if (all.length) all[all.length - 1].latest = true;
    const n = Math.min(Math.max(Math.round(max) || 12, 1), 36);
    return all.slice(-n);
}

/**
 * Comments saved before SnapshotDate existed have no report date. Takes it
 * from another version of the same month when one has it, else uses the last
 * day of the month (marked assumedDate).
 */
export function fillReportDates(entries: HistoryEntry[], revisions: Map<number, Revision[]>): HistoryEntry[] {
    return entries.map(e => {
        if (e.snapshotDate) return e;
        const fromRev = revisions.get(e.month)?.find(r => r.snapshotDate)?.snapshotDate ?? null;
        if (fromRev) return { ...e, snapshotDate: fromRev };
        const y = Math.floor(e.month / 100), m = e.month % 100;
        return { ...e, snapshotDate: new Date(y, m, 0), assumedDate: true };
    });
}

/** A point on the timeline: one month, or a quarter of older months. */
export type TimelineItem =
    | { kind: "month"; entry: HistoryEntry }
    | { kind: "quarter"; key: string; label: string; entries: HistoryEntry[] };

/** "Q1 26" for 202602. */
export function quarterLabel(month: number): string {
    return `Q${Math.ceil((month % 100) / 3)} ${String(Math.floor(month / 100) % 100).padStart(2, "0")}`;
}

/**
 * Keeps the newest `recent` months as single points and groups the older
 * ones by quarter (oldest first). A quarter is never split: when the cut
 * falls inside one, all its months stay single. recent <= 0 keeps every month.
 */
export function groupOlder(entries: HistoryEntry[], recent: number): TimelineItem[] {
    const n = Math.max(Math.round(recent) || 0, 0);
    let cut = n > 0 ? Math.max(entries.length - n, 0) : 0;
    // Never split a quarter: its older months join the recent ones
    while (cut > 0 && cut < entries.length && quarterLabel(entries[cut - 1].month) === quarterLabel(entries[cut].month)) cut--;
    const items: TimelineItem[] = [];
    for (const e of entries.slice(0, cut)) {
        const label = quarterLabel(e.month);
        const last = items[items.length - 1];
        if (last?.kind === "quarter" && last.label === label) last.entries.push(e);
        else items.push({ kind: "quarter", key: label, label, entries: [e] });
    }
    for (const e of entries.slice(cut)) items.push({ kind: "month", entry: e });
    return items;
}

/**
 * The timeline from both fields. A month in Historikk is used as it is; a
 * month only in Revisions takes its newest version (the current comment, or
 * "removed" when it was cleared). So the history still works when Historikk
 * is empty or missing. Removed months are left out when hideRemoved is set.
 * Deltas and "latest" are worked out on the result; the newest `max` are kept.
 */
export function buildTimeline(history: HistoryEntry[], revisions: Map<number, Revision[]>, max = 36, hideRemoved = true,
    fill?: { from: number; to: number; current?: number; values: Map<number, MonthValue> }): HistoryEntry[] {
    const byMonth = new Map<number, HistoryEntry>();
    for (const e of history) byMonth.set(e.month, { ...e });
    revisions.forEach((revs, month) => {
        const last = revs[0];
        if (!last || byMonth.has(month)) return;
        const dated = revs.find(r => !r.removed && r.snapshotDate)?.snapshotDate ?? null;
        byMonth.set(month, last.removed
            ? { month, at: last.at, by: last.by, amount: null, category: null, snapshotDate: dated, details: [], comment: null, delta: null, latest: false, removed: true }
            : { month, at: last.at, by: last.by, amount: last.amount, category: last.category, snapshotDate: last.snapshotDate ?? dated, details: last.details, comment: last.comment, delta: null, latest: false, removed: false });
    });
    if (fill) {
        // Nothing after `to`; every month from `from` is shown, with the report's values when no comment
        byMonth.forEach((_, m) => { if (m > fill.to) byMonth.delete(m); });
        let y = Math.floor(fill.from / 100), mo = fill.from % 100;
        while (y * 100 + mo <= fill.to) {
            const m = y * 100 + mo;
            const cur = byMonth.get(m);
            if (!cur || (cur.removed && hideRemoved)) {
                const v = fill.values.get(m);
                byMonth.set(m, { month: m, at: null, by: null, amount: v?.amount ?? null, category: null,
                    snapshotDate: v?.date ?? new Date(y, mo, 0), details: v?.details ?? [], comment: null,
                    delta: null, latest: false, removed: false, noComment: true });
            }
            if (++mo > 12) { mo = 1; y++; }
        }
        // v1.13: every month shows the report's values (the measures), also months with a comment;
        // the snapshot saved with the comment is used only for a month the report has no values for
        byMonth.forEach((e, m) => {
            const v = fill.values.get(m);
            if (!v || e.noComment) return;
            const end = new Date(Math.floor(m / 100), m % 100, 0);
            byMonth.set(m, { ...e, amount: v.amount, details: v.details, snapshotDate: v.date ?? end, assumedDate: false });
        });
    }
    let all = Array.from(byMonth.values()).sort((a, b) => a.month - b.month);
    if (hideRemoved) all = all.filter(e => !e.removed);
    let prev: number | null = null;
    for (const e of all) {
        e.latest = false;
        e.delta = null;
        if (e.amount === null) continue;
        if (prev !== null) e.delta = e.amount - prev;
        prev = e.amount;
    }
    // "Latest" is the month shown in the table; the months after it (rest of the year) are marked future
    const current = fill?.current;
    const upToNow = current !== undefined ? all.filter(e => e.month <= current) : all;
    if (upToNow.length) upToNow[upToNow.length - 1].latest = true;
    if (current !== undefined) all.forEach(e => { if (e.month > current) e.future = true; });
    const n = Math.min(Math.max(Math.round(max) || 36, 1), 36);
    // The filled months are always kept
    return all.slice(-Math.max(n, fill ? all.filter(e => e.month >= fill.from).length : 0));
}
