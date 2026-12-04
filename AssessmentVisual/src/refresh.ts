"use strict";

/**
 * Forces Power BI to query the data again. host.refreshHostData() is a
 * restricted API that does nothing in visuals not allow-listed by Microsoft,
 * and a repeated query is answered from Power BI's cache. A filter on the
 * visual itself that is always true but different every time (e.g. "key
 * column does not contain '~§r7'") makes the query new, so it goes to the
 * source (DirectQuery). Only this visual is affected.
 *
 * No Power BI dependencies, so it can be tested in plain Node.
 */

export interface KeyColumn {
    queryName?: string;
    type?: { text?: boolean; numeric?: boolean; integer?: boolean };
}

export interface RefreshFilter {
    $schema: string;
    target: { table: string; column: string };
    filterType: number;
    logicalOperator: "And";
    conditions: Array<{ operator: string; value: string | number }>;
}

/** "Table.Column" or "'My table'.Column" -> { table, column }; null for aggregates/hierarchies. */
export function parseQueryName(queryName: string | undefined): { table: string; column: string } | null {
    const m = /^'?([^'.()]+?)'?\.([^.()]+)$/.exec(queryName ?? "");
    return m ? { table: m[1], column: m[2] } : null;
}

/**
 * Printable marker. Versions before 1.3 used a control character, which is
 * saved in the report and breaks publishing to the Service
 * ("XML Parsing failed ... Illegal xml character").
 */
export const MARKER = "~§r";

/**
 * Control characters that XML 1.0 does not allow (tab, LF and CR are fine),
 * raw or as a JSON escape ("\u0001") as JSON.stringify writes them.
 */
export function hasIllegalXml(text: string): boolean {
    return /[\u0000-\u0008\u000b\u000c\u000e-\u001f]|\\u00(0[0-8bcef]|1[0-9a-f])/i.test(text);
}

/** "Table[Column]" or "'My table'[Column]" -> { table, column }; null when empty or not that form. */
export function parseColumnRef(text: string | undefined): { table: string; column: string } | null {
    const m = /^\s*'?([^'[\]]+?)'?\s*\[\s*([^\]]+?)\s*\]\s*$/.exec(text ?? "");
    return m ? { table: m[1].trim(), column: m[2] } : null;
}

export interface DateFilter {
    $schema: string;
    target: { table: string; column: string };
    filterType: number;
    operator: "In";
    values: Array<number | string>;
}

/**
 * v1.44: the customer shown in Compare as a basic filter on a disconnected column (e.g.
 * CompareKunde[Kundenummer]), so [Dagsverdier] only computes that customer. A number when the key is numeric.
 */
export function buildKeyFilter(columnRef: string | undefined, key: string | null, numeric: boolean): DateFilter | null {
    const target = parseColumnRef(columnRef);
    if (!target || key === null || key === "") return null;
    const value = numeric && Number.isFinite(Number(key)) ? Number(key) : key;
    return {
        // eslint-disable-next-line powerbi-visuals/no-http-string
        $schema: "http://powerbi.com/product/schema#basic",
        target,
        filterType: 1,
        operator: "In",
        values: [value]
    };
}

/**
 * v1.43: the dates picked in Compare as a basic filter (powerbi-models FilterType.Basic = 1) on a
 * disconnected column of whole numbers YYYYMMDD (e.g. CompareDato[DatoNr]). The [Dagsverdier] measure
 * reads them and computes only those days. null when the column is not given or there are no dates.
 */
export function buildDateFilter(columnRef: string | undefined, isoDates: string[]): DateFilter | null {
    const target = parseColumnRef(columnRef);
    const values = Array.from(new Set(isoDates.filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).map(d => Number(d.replace(/-/g, ""))))).sort((a, b) => a - b);
    if (!target || !values.length) return null;
    return {
        // Schema id from powerbi-models (an identifier, not a URL that is fetched)
        // eslint-disable-next-line powerbi-visuals/no-http-string
        $schema: "http://powerbi.com/product/schema#basic",
        target,
        filterType: 1,
        operator: "In",
        values
    };
}

/** Advanced filter (powerbi-models FilterType.Advanced = 0) that keeps every row. */
export function buildRefreshFilter(keys: KeyColumn[], counter: number): RefreshFilter | null {
    const usable = keys
        .map(c => ({ c, target: parseQueryName(c.queryName) }))
        .filter(x => x.target);
    // Prefer a text key: "does not contain <marker>" is true for every value, also blanks
    const text = usable.find(x => x.c.type?.text);
    const pick = text ?? usable.find(x => x.c.type?.numeric || x.c.type?.integer);
    if (!pick) return null;
    const condition = text
        ? { operator: "DoesNotContain", value: `${MARKER}${counter}` }
        // Keys like YYYYMM or customer numbers are never below -1e12; blank counts as 0
        : { operator: "GreaterThan", value: -1e12 - counter };
    return {
        // Schema id from powerbi-models (an identifier, not a URL that is fetched)
        // eslint-disable-next-line powerbi-visuals/no-http-string
        $schema: "http://powerbi.com/product/schema#advanced",
        target: pick.target,
        filterType: 0,
        logicalOperator: "And",
        conditions: [condition]
    };
}
