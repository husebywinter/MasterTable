"use strict";

/**
 * Display and key formatting for data view values. Covers the common Power BI
 * format strings (#,0 / 0.00 / 0.0 % / dates) without the formatting-utils
 * dependency. No Power BI dependencies, so it can be tested in plain Node.
 */

type Primitive = string | number | boolean | Date | null | undefined;

export const BLANK = "(Blank)";

const pad = (n: number) => String(n).padStart(2, "0");

/** Stable text for a key value: dates as YYYY-MM-DD, numbers without grouping. */
export function keyText(v: Primitive): string {
    if (v === null || v === undefined || v === "") return BLANK;
    if (v instanceof Date) return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
    return String(v);
}

/**
 * Power BI sends date/time measures as ISO text ("2026-12-01T06:45:46.000Z").
 * The trailing Z is not a real time zone: the value is the wall-clock time
 * from the source (the views already give Oslo time), so the parts are used
 * as they are, without converting. Returns null for anything else.
 */
export function parseIsoDateTime(v: unknown): Date | null {
    if (typeof v !== "string") return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:[.:]\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/.exec(v.trim());
    if (!m) return null;
    const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0));
    return isNaN(d.getTime()) ? null : d;
}

/** True when the date has a time of day (not midnight). */
export function hasTime(d: Date): boolean {
    return d.getHours() !== 0 || d.getMinutes() !== 0 || d.getSeconds() !== 0;
}

export class ValueFormat {
    private readonly cache = new Map<string, Intl.NumberFormat>();

    constructor(private readonly locale: string) { }

    format(v: Primitive, formatString?: string): string {
        if (v === null || v === undefined || v === "") return "";
        if (v instanceof Date) {
            const date = `${pad(v.getDate())}.${pad(v.getMonth() + 1)}.${v.getFullYear()}`;
            return hasTime(v) ? `${date} ${pad(v.getHours())}:${pad(v.getMinutes())}` : date;
        }
        if (typeof v === "boolean") return v ? "True" : "False";
        if (typeof v !== "number") return String(v);
        if (!Number.isFinite(v)) return String(v);

        const fmt = formatString ?? "";
        const percent = /%/.test(fmt.replace(/"[^"]*"|\\./g, ""));
        const decimals = ValueFormat.decimals(fmt, v);
        const key = `${decimals}|${percent}`;
        let nf = this.cache.get(key);
        if (!nf) {
            nf = new Intl.NumberFormat(this.locale, {
                style: percent ? "percent" : "decimal",
                minimumFractionDigits: decimals,
                maximumFractionDigits: decimals
            });
            this.cache.set(key, nf);
        }
        return nf.format(v);
    }

    /** Decimals from the first section of the format string; integers keep 0, others up to 2. */
    static decimals(fmt: string, v: number): number {
        const section = fmt.split(";")[0];
        const m = /\.([0#]+)/.exec(section);
        if (m) return m[1].replace(/#/g, "").length || (Number.isInteger(v) ? 0 : m[1].length);
        if (/[0#]/.test(section)) return 0;
        return Number.isInteger(v) ? 0 : 2;
    }
}

/** Norwegian clock time, "09:41". */
export function clockText(d: Date): string {
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Norwegian date and time, "01.12.2026 09:41". */
export function dateTimeText(d: Date): string {
    return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${clockText(d)}`;
}
