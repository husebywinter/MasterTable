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
