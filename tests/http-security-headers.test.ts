import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import nextConfig from "../next.config";
import {
  FRAME_ANCESTORS,
  FRAME_ANCESTORS_CSP,
  FRAME_ANCESTORS_SOURCE,
  HSTS_VALUE,
  ROUTES_WITH_OWN_CSP,
  receivesGlobalFrameAncestors,
  securityHeaderRules,
} from "../lib/http-security-headers";

const root = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
type Rule = { source: string; headers: { key: string; value: string }[] };

async function configRules(): Promise<Rule[]> {
  assert.ok(nextConfig.headers, "next.config.ts doit définir headers()");
  return (await nextConfig.headers!()) as Rule[];
}

function headersFor(rules: Rule[], pathname: string) {
  const out: { key: string; value: string }[] = [];
  for (const rule of rules) {
    if (new RegExp("^" + rule.source + "$").test(pathname)) out.push(...rule.headers);
  }
  return out;
}

function walk(dir: string, pick: (full: string, name: string) => boolean, acc: string[] = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, pick, acc);
    else if (pick(full, name)) acc.push(full);
  }
  return acc;
}

test("HSTS : valeur A3 sur toutes les routes, y compris /depot", async () => {
  assert.equal(HSTS_VALUE, "max-age=31536000; includeSubDomains");
  const rules = await configRules();
  for (const p of ["/", "/admin", "/wallet", "/depot", "/api/documents/abc", "/dossier-whatsapp/x"]) {
    const hsts = headersFor(rules, p).filter((h) => h.key.toLowerCase() === "strict-transport-security");
    assert.equal(hsts.length, 1, p);
    assert.equal(hsts[0].value, "max-age=31536000; includeSubDomains", p);
  }
  assert.doesNotMatch(HSTS_VALUE, /preload/);
});

test("CSP frame-ancestors : 'self' + origines Telegram Web (A2)", async () => {
  assert.deepEqual([...FRAME_ANCESTORS], ["'self'", "https://web.telegram.org", "https://*.telegram.org"]);
  assert.equal(FRAME_ANCESTORS_CSP, "frame-ancestors 'self' https://web.telegram.org https://*.telegram.org");
  const rules = await configRules();
  for (const p of ["/", "/admin", "/wallet", "/dossier-whatsapp/x", "/api/orders"]) {
    const csp = headersFor(rules, p).filter((h) => h.key.toLowerCase() === "content-security-policy");
    assert.equal(csp.length, 1, p);
    assert.match(csp[0].value, /^frame-ancestors /);
    const tokens = csp[0].value.split(/\s+/);
    for (const origin of ["'self'", "https://web.telegram.org", "https://*.telegram.org"]) {
      assert.ok(tokens.includes(origin), p + " " + origin);
    }
    assert.doesNotMatch(csp[0].value, /'none'/);
  }
});

test("aucun X-Frame-Options (DENY casserait la Mini App Telegram)", async () => {
  const rules = await configRules();
  for (const rule of rules) for (const h of rule.headers) assert.notEqual(h.key.toLowerCase(), "x-frame-options");
  const files = ["app", "lib", "components"].flatMap((d) => walk(join(root, d), (_f, n) => /\.(ts|tsx|mjs|js)$/.test(n)));
  files.push(join(root, "next.config.ts"));
  for (const f of files) assert.doesNotMatch(readFileSync(f, "utf8"), /["']x-frame-options["']/i, f);
});

test("en-têtes historiques conservés", async () => {
  const h = headersFor(await configRules(), "/");
  assert.ok(h.some((x) => x.key === "X-Content-Type-Options" && x.value === "nosniff"));
  assert.ok(h.some((x) => x.key === "Referrer-Policy" && x.value === "strict-origin-when-cross-origin"));
  assert.ok(h.some((x) => x.key === "Permissions-Policy" && x.value === "camera=(), microphone=(), geolocation=()"));
  assert.equal(nextConfig.poweredByHeader, false);
});

test("/depot : exclu de la CSP globale, CSP stricte intacte, pas de doublon", async () => {
  const rules = await configRules();
  assert.deepEqual(rules.map((r) => r.source), ["/(.*)", FRAME_ANCESTORS_SOURCE]);
  for (const p of ["/depot", "/depot/", "/depot/x"]) {
    assert.equal(receivesGlobalFrameAncestors(p), false, p);
    const csp = headersFor(rules, p).filter((h) => h.key.toLowerCase() === "content-security-policy");
    assert.equal(csp.length, 0, p + " ne doit pas recevoir de CSP depuis next.config");
  }
  assert.equal(receivesGlobalFrameAncestors("/depotx"), true);
  const depot = read("app/depot/route.ts");
  assert.ok(
    depot.includes(
      "default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    ),
    "la CSP stricte de /depot doit rester inchangée",
  );
});

test("routes ayant déjà leur propre CSP exclues (next.config remplace la CSP de route)", async () => {
  for (const p of ["/api/documents/abc", "/api/supplier-files/abc", "/api/whatsapp/drafts/a/portal/files/b"]) {
    assert.equal(receivesGlobalFrameAncestors(p), false, p);
  }
  assert.equal(receivesGlobalFrameAncestors("/api/documents"), true);
  assert.equal(ROUTES_WITH_OWN_CSP.length, 5);
  const owners = walk(join(root, "app"), (f, n) => n === "route.ts" && /Content-Security-Policy/i.test(readFileSync(f, "utf8")))
    .map((f) => f.slice(root.length + 1))
    .sort();
  const expected = [
    "app/depot/route.ts",
    "app/api/documents/[id]/route.ts",
    "app/api/supplier-files/[id]/route.ts",
    "app/api/whatsapp/drafts/[id]/portal/files/[fileId]/route.ts",
  ].sort();
  assert.deepEqual(owners, expected, "nouvelle route avec CSP : l'ajouter à ROUTES_WITH_OWN_CSP");
  assert.ok(read("app/api/documents/[id]/route.ts").includes("default-src 'none'; frame-ancestors 'self'"));
});

test("securityHeaderRules est bien la source utilisée par next.config.ts", async () => {
  assert.deepEqual(await configRules(), securityHeaderRules());
});
