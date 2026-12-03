"use strict";

/**
 * The Period field (v1.10): the visual gets one row per customer and month
 * and picks the month itself (Year and Month at the top), because a custom
 * visual cannot filter its own data. No Power BI dependencies.
 */

/** A month key YYYYMM from 202611, "202611", "2026-11", an ISO date or a Date; anything else gives null. */
export function periodKey(v: unknown): number | null {
    if (v instanceof Date) return isNaN(v.getTime()) ? null : v.getFullYear() * 100 + v.getMonth() + 1;
    const t = typeof v === "number" ? String(Math.round(v)) : typeof v === "string" ? v.trim() : "";
    const m = /^(\d{4})(\d{2})$/.exec(t) ?? /^(\d{4})-(\d{1,2})(?:-\d{1,2}(?:T.*)?)?$/.exec(t);
    if (!m) return null;
    const y = +m[1], mo = +m[2];
    return y >= 2000 && y <= 2099 && mo >= 1 && mo <= 12 ? y * 100 + mo : null;
}

/** The chosen month when it is still in the data, else the newest. */
export function pickPeriod(available: number[], current: number | null): number | null {
    if (!available.length) return null;
    return current !== null && available.includes(current) ? current : Math.max(...available);
}

/** Years in the data, newest first. */
export function periodYears(available: number[]): number[] {
    return Array.from(new Set(available.map(p => Math.floor(p / 100)))).sort((a, b) => b - a);
}

/** Months (1-12) in the data for a year, in calendar order. */
export function periodMonths(available: number[], year: number): number[] {
    return available.filter(p => Math.floor(p / 100) === year).map(p => p % 100).sort((a, b) => a - b);
}

/** The newest month of a year in the data (when the user picks another year). */
export function latestInYear(available: number[], year: number, preferMonth?: number): number | null {
    const months = periodMonths(available, year);
    if (!months.length) return null;
    const m = preferMonth !== undefined && months.includes(preferMonth) ? preferMonth : months[months.length - 1];
    return year * 100 + m;
}

/** A month key moved by n months (202601, -1 gives 202512). */
export function addMonths(month: number, n: number): number {
    const i = Math.floor(month / 100) * 12 + (month % 100 - 1) + n;
    return Math.floor(i / 12) * 100 + (i % 12) + 1;
}

/** Rolling 14 months: the month before the same month a year before, up to the month (Jan 2027: Dec 2025 - Jan 2027). */
export function yearWindow(month: number): { from: number; to: number; current: number } {
    return { from: addMonths(month, -13), to: month, current: month };
}

/** Every month key from `from` to `to`, inclusive. */
export function monthsBetween(from: number, to: number): number[] {
    const out: number[] = [];
    let y = Math.floor(from / 100), m = from % 100;
    while (y * 100 + m <= to && out.length < 1200) {
        out.push(y * 100 + m);
        if (++m > 12) { m = 1; y++; }
    }
    return out;
}

/**
 * The n rows with the largest value (by size when `bySize`, so large negative
 * amounts count too). Blank values come last. n <= 0 keeps every row. The
 * original order is kept.
 */
export function topN<T>(rows: T[], n: number, value: (r: T) => number | null, bySize = false): T[] {
    const count = Math.round(n) || 0;
    if (count <= 0 || rows.length <= count) return rows;
    const score = (r: T) => {
        const v = value(r);
        return v === null || !Number.isFinite(v) ? -Infinity : bySize ? Math.abs(v) : v;
    };
    const keep = new Set(rows.map((r, i) => ({ i, s: score(r) })).sort((a, b) => b.s - a.s || a.i - b.i).slice(0, count).map(x => x.i));
    return rows.filter((_, i) => keep.has(i));
}
