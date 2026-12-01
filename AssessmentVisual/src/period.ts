"use strict";

/**
 * Status date -> month key, and the "previous comment" field.
 * When the Statusdato field is used, each row's key is
 * [YYYYMM of the status date, ...Radnøkkel], so a comment belongs to the
 * month the report shows. No Power BI dependencies.
 */

import { parseIsoDateTime } from "./format";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Date value from Power BI (Date, ISO text or yyyy-mm-dd) -> Date at local midnight, or null. */
export function toDate(v: unknown): Date | null {
    if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
    if (typeof v === "string" && v.trim()) {
        // "2026-11-30T23:00:00.000Z" is 01.12.2026 in Oslo: convert before taking the date
        const dt = parseIsoDateTime(v);
        if (dt) return new Date(dt.getFullYear(), dt.getMonth(), dt.getDate());
        const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v.trim());
        if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
        const d = new Date(v);
        return isNaN(d.getTime()) ? null : d;
    }
    return null;
}

/** YYYYMM, e.g. 202611. */
export function monthKey(d: Date): number {
    return d.getFullYear() * 100 + d.getMonth() + 1;
}

/** "November 2026" */
export function monthName(key: number): string {
    return `${MONTHS[(key % 100) - 1]} ${Math.floor(key / 100)}`;
}

/** "Status as of 30.11.2026 · November 2026" */
export function statusText(d: Date): string {
    const dd = String(d.getDate()).padStart(2, "0"), mm = String(d.getMonth() + 1).padStart(2, "0");
    return `Status as of ${dd}.${mm}.${d.getFullYear()} · ${monthName(monthKey(d))}`;
}

export interface Previous {
    text: string;
    /** Month of the previous comment (YYYYMM), when the measure sends it. */
    month: number | null;
}

/**
 * The Forrige kommentar measure returns the comment, optionally prefixed with
 * its month: "202610|Venter på endringsordre". The prefix is shown as "Oct"
 * and is not part of the text that "Use" copies.
 */
export function parsePrevious(v: unknown): Previous | null {
    if (v === null || v === undefined) return null;
    const s = String(v);
    const m = /^(\d{6})\|([\s\S]*)$/.exec(s);
    const text = (m ? m[2] : s).trim();
    if (!text) return null;
    return { text, month: m ? Number(m[1]) : null };
}

/** Placeholder for an empty comment field: "Oct: …", "Oct 2025: …" (other year) or "Last: …". */
export function previousLabel(p: Previous, statusMonth: number | null): string {
    if (p.month === null || (p.month % 100) < 1 || (p.month % 100) > 12) return `Last: ${p.text}`;
    const short = SHORT[(p.month % 100) - 1];
    const sameYear = statusMonth !== null && Math.floor(statusMonth / 100) === Math.floor(p.month / 100);
    return `${sameYear ? short : `${short} ${Math.floor(p.month / 100)}`}: ${p.text}`;
}

/** "2026-11-30" (local date, no time zone shift). */
export function isoDate(d: Date): string {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
