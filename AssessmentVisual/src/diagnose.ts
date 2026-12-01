"use strict";

import { buildUrl, validateEndpoint } from "./api";

/**
 * Connection test for the write-back endpoint. The browser hides why a fetch
 * failed ("Failed to fetch"), so this narrows it down step by step:
 *  1. settings      - URL and key filled in and well-formed
 *  2. web access    - Power BI allows the visual to call this URL
 *  3. reachability  - a no-cors request reaches the host at all (network, DNS,
 *                     firewall, browser local-network block)
 *  4. API           - a real CORS POST with an empty body; the function answers
 *                     400 "batchId must be a UUID" without touching the database
 *  5. database      - the function's own network test (GET /api/assessment/nettest):
 *                     how it resolves the SQL server and whether TCP 1433 answers
 * No Power BI dependencies: web access status and fetch are passed in.
 */

export type StepStatus = "ok" | "fail" | "warn" | "skip";

export interface DiagStep {
    name: string;
    status: StepStatus;
    detail: string;
}

export interface DiagResult {
    steps: DiagStep[];
    conclusion: string;
    ok: boolean;
}

export type WebAccessStatus = "Allowed" | "NotDeclared" | "NotSupported" | "DisabledByAdmin" | "Unknown";

export interface DiagDeps {
    fetch: typeof fetch;
    webAccess: (url: string) => Promise<WebAccessStatus>;
    timeoutMs?: number;
}

/** URL for display: the key in ?code= is shortened, e.g. "abcd…==". */
export function maskUrl(url: string): string {
    try {
        const u = new URL(url);
        const code = u.searchParams.get("code");
        if (code) u.searchParams.set("code", code.length > 8 ? `${code.slice(0, 4)}…${code.slice(-2)}` : "…");
        return decodeURIComponent(u.toString());
    } catch {
        return url;
    }
}

function errorText(err: unknown): string {
    if (err instanceof Error) return `${err.name}: ${err.message}`;
    return String(err);
}

async function withTimeout<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
        return await run(controller.signal);
    } finally {
        clearTimeout(timer);
    }
}

/** Result of GET /api/assessment/nettest (see AzureFunction/src/functions/networkTest.js). */
interface NetTest {
    sqlServer: string | null;
    dns?: { addresses?: string[]; private?: boolean; error?: string };
    tcp1433?: { open: boolean; error?: string; ms: number };
    conclusion?: string;
}

/**
 * 5. Database network, seen from the Function App: asks the function how it
 * resolves the SQL server and whether TCP 1433 answers.
 */
async function databaseStep(api: URL, deps: DiagDeps, timeout: number, steps: DiagStep[]): Promise<DiagResult> {
    const name = "Function → database";
    const testUrl = new URL("/api/assessment/nettest", api.origin);
    const code = api.searchParams.get("code");
    if (code) testUrl.searchParams.set("code", code);
    let body: NetTest | null = null;
    try {
        const res = await withTimeout(timeout, signal => deps.fetch(testUrl.toString(), { method: "GET", cache: "no-store", signal }));
        if (res.status === 404) {
            steps.push({ name, status: "skip", detail: "The network test is missing in the function. Deploy the latest MasterTable-function.zip to test the path to the database." });
            return { steps, ok: true, conclusion: "The connection to the function works. The path on to the database could not be tested (old function package)." };
        }
        body = JSON.parse(await res.text()) as NetTest;
    } catch (err) {
        steps.push({ name, status: "skip", detail: `Could not run the network test (${errorText(err)}).` });
        return { steps, ok: true, conclusion: "The connection to the function works. The path on to the database could not be tested." };
    }

    const ip = body.dns?.addresses?.[0];
    const tcp = body.tcp1433;
    const parts = [
        ip ? `${body.sqlServer} → ${ip} (${body.dns.private ? "private" : "public"} address)` : `DNS: ${body.dns?.error ?? "no address"}`,
        tcp ? (tcp.open ? `port 1433 open (${tcp.ms} ms)` : `port 1433 not answering (${tcp.error})`) : ""
    ].filter(Boolean);
    const ok = !!ip && body.dns.private === true && tcp?.open === true;
    steps.push({ name, status: ok ? "ok" : "fail", detail: parts.join(", ") + "." });
    return {
        steps,
        ok,
        conclusion: ok
            ? "The whole path works: visual → function → database. If saving still fails, it is sign-in or permissions in the database (see the Function App log)."
            : (body.conclusion ?? "The function cannot reach the database. Send this test to IT.")
    };
}

export async function diagnose(endpoint: string, functionKey: string, deps: DiagDeps): Promise<DiagResult> {
    const steps: DiagStep[] = [];
    const timeout = deps.timeoutMs ?? 15000;
    const done = (conclusion: string, ok = false): DiagResult => ({ steps, conclusion, ok });

    // 1. Settings
    const endpointError = validateEndpoint(endpoint);
    if (endpointError) {
        steps.push({ name: "Settings", status: "fail", detail: endpointError });
        return done("Fix the Function URL under Format › Write-back.");
    }
    const url = buildUrl(endpoint, functionKey);
    const parsed = new URL(url);
    const hasKey = !!parsed.searchParams.get("code");
    const pathOk = /\/api\/(assessment|driftoppdrag)\/save\/?$/i.test(parsed.pathname);
    steps.push({
        name: "Settings",
        status: pathOk && hasKey ? "ok" : "warn",
        detail: `Calling ${maskUrl(url)}`
            + (pathOk ? "" : ". The address does not end with /api/assessment/save or /api/driftoppdrag/save.")
            + (hasKey ? "" : ". Function key missing (no ?code= and an empty key field).")
    });

    // 2. Web access privilege
    let access: WebAccessStatus = "Unknown";
    try {
        access = await deps.webAccess(parsed.origin);
    } catch {
        access = "Unknown";
    }
    const accessText: Record<WebAccessStatus, string> = {
        Allowed: "Power BI allows the visual to call this address.",
        NotDeclared: "The address is not in the visual's list of allowed domains (capabilities.json › WebAccess). The visual must be rebuilt with the address.",
        NotSupported: "Web access is not supported in this environment.",
        DisabledByAdmin: "A Power BI admin has blocked web access for visuals (tenant setting).",
        Unknown: "Power BI does not report a status here. The test continues."
    };
    steps.push({
        name: "Web access in Power BI",
        status: access === "Allowed" ? "ok" : access === "Unknown" ? "skip" : "fail",
        detail: accessText[access]
    });
    if (access === "NotDeclared" || access === "DisabledByAdmin" || access === "NotSupported") {
        return done(accessText[access]);
    }

    // 3. Reachability (no-cors: no CORS check, so a failure here is network/DNS/firewall/browser block)
    let reachable = false;
    try {
        await withTimeout(timeout, signal => deps.fetch(`${parsed.origin}/`, { mode: "no-cors", cache: "no-store", signal }));
        reachable = true;
        steps.push({ name: "Network", status: "ok", detail: `The browser reaches ${parsed.host}.` });
    } catch (err) {
        const timedOut = err instanceof Error && err.name === "AbortError";
        steps.push({
            name: "Network",
            status: "fail",
            detail: timedOut
                ? `No answer from ${parsed.host} in ${timeout / 1000} seconds (${errorText(err)}).`
                : `The browser cannot reach ${parsed.host} (${errorText(err)}).`
        });
    }
    if (!reachable) {
        return done("The call is stopped before it reaches the function. Possible causes: not on the corporate network/VPN, a firewall, "
            + "or the browser blocking calls from Power BI to a private address (local network). "
            + "Open the address in a separate tab: if it works there, it is the browser's local network block.");
    }

    // 4. API call (real CORS POST, empty body: validation fails before the database is touched)
    try {
        const res = await withTimeout(timeout, signal => deps.fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{}",
            cache: "no-store",
            signal
        }));
        const text = await res.text().catch(() => "");
        if (res.status === 400 && /batchId/i.test(text)) {
            steps.push({ name: "Function and key", status: "ok", detail: "The function answers and the key is valid (HTTP 400 on the test call, as expected)." });
            return databaseStep(parsed, deps, timeout, steps);
        }
        const byStatus: Record<number, string> = {
            401: "Wrong or missing function key (HTTP 401). Copy the key again via «Get function URL».",
            403: "Rejected (HTTP 403): network restriction (Access restrictions) or wrong key.",
            404: "Function not found (HTTP 404). Check that the URL ends with /api/assessment/save (or /api/driftoppdrag/save) and that the latest function package is deployed."
        };
        const detail = byStatus[res.status] ?? `Unexpected answer: HTTP ${res.status}${text ? ` – ${text.slice(0, 200)}` : ""}`;
        steps.push({ name: "Function and key", status: "fail", detail });
        return done(detail);
    } catch (err) {
        steps.push({
            name: "Function and key",
            status: "fail",
            detail: `The browser stopped the call (${errorText(err)}).`
        });
        return done("The network works, but the browser stops the call itself. It is almost always CORS: add * under "
            + "Function App › API › CORS. If * is already there, it may be the browser's local network block; "
            + "press F12 › Console for details.");
    }
}
