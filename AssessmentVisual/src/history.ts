"use strict";

/**
 * The Historikk field: the customer's comments per month as they are now in
 * dbo.DriftOppdragComment (one row per month), sent by the [Historikk]
 * measure as one text value:
 *
 *   month ␟ modifiedAt ␟ modifiedBy ␟ amount ␟ category ␟ snapshotDate ␟ comment ␞ next month …
 *
 * snapshotDate (YYYY-MM-DD, the report date when the comment was saved) came
 * in v1.4.1; the v1.4 measure without it is still read.
 *
 * ␞ (U+241E) separates months and ␟ (U+241F) fields: printable symbols that
 * do not occur in normal comments. No Power BI dependencies.
 */

import { parseIsoDateTime } from "./format";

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
    comment: string | null;
    /** Change in amount from the month before (when both have an amount). */
    delta: number | null;
    /** The newest month. */
    latest: boolean;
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

/** "Nov 26" */
export function shortMonth(key: number): string {
    return `${SHORT[(key % 100) - 1]} ${String(Math.floor(key / 100) % 100).padStart(2, "0")}`;
}

const SHORT = ["Jan", "Feb", "Mar", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Des"];

/** Oldest to newest, at most `max` (the newest). Months without month key or content are skipped. */
export function parseHistory(v: unknown, max = 12): HistoryEntry[] {
    if (typeof v !== "string" || !v.trim()) return [];
    const byMonth = new Map<number, HistoryEntry>();
    for (const part of v.split(ROW_SEP)) {
        const f = part.split(FIELD_SEP);
        const month = Number((f[0] ?? "").trim());
        if (!/^\d{6}$/.test(String(month)) || month % 100 < 1 || month % 100 > 12) continue;
        // v1.4.1 measure: 7 fields, the 6th a date or empty
        const hasDate = f.length >= 7 && /^(\d{4}-\d{2}-\d{2})?$/.test((f[5] ?? "").trim());
        const entry: HistoryEntry = {
            month,
            at: parseIsoDateTime((f[1] ?? "").trim()),
            by: text(f[2]),
            amount: amount(f[3]),
            category: text(f[4]),
            snapshotDate: hasDate ? parseDate(f[5]) : null,
            // The comment is last, so a separator inside it cannot shift the other fields
            comment: text(f.slice(hasDate ? 6 : 5).join(FIELD_SEP)),
            delta: null,
            latest: false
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
