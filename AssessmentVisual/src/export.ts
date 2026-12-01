"use strict";

import * as XLSX from "xlsx-js-style";
import { hasTime } from "./format";

export type RawValue = string | number | boolean | Date | null;

export interface ExportColumn {
    header: string;
    /** Power BI format string of a measure; used as the Excel number format. */
    format?: string;
}

export interface ExportRow {
    values: RawValue[];
    category: string | null;
    comment: string | null;
    previous?: string | null;
    dirty: boolean;
    /** Values of the columns after the comment (ExportInput.trailing). */
    trailing?: RawValue[];
}

export interface ExportInput {
    sheetName: string;
    columns: ExportColumn[];
    categoryHeader: string;
    commentHeader: string;
    categories: string[];
    colorCategories: boolean;
    /** false = no category column (default true). */
    showCategory?: boolean;
    /** Header of a "Forrige kommentar" column after the comment; omitted when not set. */
    previousHeader?: string;
    /** Columns after the comment ("After comment" field). */
    trailing?: ExportColumn[];
    rows: ExportRow[];
}

export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** Same colours as the visual's category pills (.cat-0 ... .cat-5). */
const CATEGORY_FILLS: Array<[string, string]> = [
    ["DFF6DD", "0E5C0E"], ["FED9CC", "8A3707"], ["EDEBE9", "3B3A39"],
    ["DEECF9", "004578"], ["FDE7E9", "A4262C"], ["F4E6F7", "5C2E91"]
];
const BORDER = { style: "thin", color: { rgb: "E1DFDD" } };
const HEADER_BORDER = { style: "thin", color: { rgb: "8A8886" } };

/**
 * Power BI and Excel number formats share the common cases (#,0 / 0.00 /
 * 0.0 %). Excel has no space before %, and an empty format means General.
 */
export function excelNumFmt(pbiFormat: string | undefined, value: number): string {
    const f = (pbiFormat ?? "").trim();
    if (!f) return Number.isInteger(value) ? "#,##0" : "#,##0.00";
    return f.replace(/\s+%/g, "%").replace(/#,0(?![#0])/g, "#,##0");
}

/** Builds a one-sheet workbook: header, data columns, category (coloured) and comment. */
export function buildWorkbook(input: ExportInput): XLSX.WorkBook {
    const headerStyle = {
        font: { bold: true, color: { rgb: "252423" } },
        fill: { fgColor: { rgb: "F3F2F1" } },
        border: { bottom: HEADER_BORDER },
        alignment: { vertical: "center" }
    };
    const withCategory = input.showCategory !== false;
    const header = [...input.columns.map(c => c.header), ...(withCategory ? [input.categoryHeader] : []), input.commentHeader,
        ...(input.previousHeader ? [input.previousHeader] : []), ...(input.trailing ?? []).map(c => c.header)]
        .map(v => ({ v, t: "s", s: headerStyle }));

    const border = { bottom: BORDER };
    const dirtyFill = { fgColor: { rgb: "FFF4CE" } };
    const valueCell = (v: RawValue | undefined, format: string | undefined): object => {
        if (v === null || v === undefined || v === "") return { v: "", t: "s", s: { border } };
        if (v instanceof Date) return { v, t: "d", s: { border, numFmt: hasTime(v) ? "dd.mm.yyyy hh:mm" : "yyyy-mm-dd" } };
        if (typeof v === "number") return { v, t: "n", s: { border, numFmt: excelNumFmt(format, v), alignment: { horizontal: "right" } } };
        if (typeof v === "boolean") return { v, t: "b", s: { border } };
        return { v: String(v), t: "s", s: { border } };
    };
    const rows = input.rows.map(r => {
        const cells: object[] = r.values.map((v, i) => valueCell(v, input.columns[i]?.format));

        const ci = r.category === null ? -1 : input.categories.indexOf(r.category);
        const [bg, fg] = input.colorCategories && ci >= 0 ? CATEGORY_FILLS[ci % CATEGORY_FILLS.length] : [null, null];
        if (withCategory) cells.push({
            v: r.category ?? "", t: "s",
            s: { border, ...(bg ? { fill: { fgColor: { rgb: bg } }, font: { color: { rgb: fg } } } : {}) }
        });
        cells.push({
            v: r.comment ?? "", t: "s",
            s: { border, alignment: { wrapText: true, vertical: "top" }, ...(r.dirty ? { fill: dirtyFill } : {}) }
        });
        if (input.previousHeader) cells.push({ v: r.previous ?? "", t: "s", s: { border, font: { color: { rgb: "605E5C" } } } });
        (input.trailing ?? []).forEach((c, i) => cells.push(valueCell(r.trailing?.[i], c.format)));
        return cells;
    });

    const ws = XLSX.utils.aoa_to_sheet([header, ...rows], { cellDates: true });
    const nCols = header.length;
    const catCol = withCategory ? input.columns.length : -1;
    const comCol = input.columns.length + (withCategory ? 1 : 0);
    const prevCol = input.previousHeader ? comCol + 1 : -1;
    ws["!cols"] = header.map((h, c) => {
        if (c === prevCol) return { wch: 50 };
        if (c === comCol) return { wch: 60 };
        const longest = Math.max(String(h.v).length, ...rows.slice(0, 500).map(r => displayLength((r[c] as { v: unknown }).v)));
        return { wch: Math.min(Math.max(longest + 2, 8), c === catCol ? 22 : 45) };
    });
    ws["!freeze"] = { xSplit: 0, ySplit: 1 };
    ws["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: nCols - 1 } }) };

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, safeSheetName(input.sheetName));
    return wb;
}

function displayLength(v: unknown): number {
    if (v instanceof Date) return 10;
    if (typeof v === "number") return v.toLocaleString("nb-NO").length + 1;
    return String(v ?? "").length;
}

/** Excel sheet names: max 31 characters, none of : \ / ? * [ ] */
export function safeSheetName(name: string): string {
    const s = (name || "Assessments").replace(/[:\\/?*[\]]/g, " ").trim().slice(0, 31);
    return s || "Assessments";
}

export function workbookBase64(wb: XLSX.WorkBook): string {
    return XLSX.write(wb, { bookType: "xlsx", type: "base64", cellStyles: true }) as string;
}

export function workbookBlob(wb: XLSX.WorkBook): Blob {
    const bytes = XLSX.write(wb, { bookType: "xlsx", type: "array", cellStyles: true }) as ArrayBuffer;
    return new Blob([bytes], { type: XLSX_MIME });
}
