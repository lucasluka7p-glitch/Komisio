/**
 * En-têtes de sécurité HTTP globaux (audit infra Komi-Ops, points A2 et A3).
 *
 * - A3 : Strict-Transport-Security (HSTS).
 * - A2 : CSP limitée à `frame-ancestors`, autorisant 'self' et les origines Telegram Web
 *   (la Mini App Telegram s'affiche dans une iframe : jamais de `X-Frame-Options: DENY`).
 *
 * Ce module ne dépend d'aucun runtime Next.js afin d'être testable unitairement.
 */

export type HeaderEntry = { key: string; value: string };
export type HeaderRule = { source: string; headers: HeaderEntry[] };

/** A3 — 1 an, sous-domaines inclus (pas de `preload`, décision irréversible côté navigateurs). */
export const HSTS_VALUE = "max-age=31536000; includeSubDomains";

/** A2 — origines autorisées à embarquer Komisio dans une iframe. */
export const FRAME_ANCESTORS = ["'self'", "https://web.telegram.org", "https://*.telegram.org"] as const;

/** CSP volontairement réduite à `frame-ancestors` : aucune autre directive n'est imposée aux pages. */
export const FRAME_ANCESTORS_CSP = `frame-ancestors ${FRAME_ANCESTORS.join(" ")}`;

export const HSTS_HEADER: HeaderEntry = { key: "Strict-Transport-Security", value: HSTS_VALUE };
export const FRAME_ANCESTORS_HEADER: HeaderEntry = { key: "Content-Security-Policy", value: FRAME_ANCESTORS_CSP };

/** En-têtes historiques conservés à l'identique. */
export const BASE_SECURITY_HEADERS: HeaderEntry[] = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

/**
 * Routes qui posent déjà leur propre `Content-Security-Policy`.
 *
 * Vérifié sur Next.js 15.5 (`next start`) : lorsqu'une règle `headers()` de `next.config.ts`
 * définit `Content-Security-Policy` pour un chemin, elle REMPLACE la CSP renvoyée par le
 * gestionnaire de route. Appliquer la CSP globale à `/depot` remplacerait donc sa CSP stricte
 * à nonce (`default-src 'none'; … frame-ancestors 'none'`) par la seule directive
 * `frame-ancestors`, ce qui l'affaiblirait. Ces routes sont donc exclues de la règle globale ;
 * elles conservent leur propre protection anti-iframe (`frame-ancestors 'none'` ou `'self'`,
 * ou `sandbox`). Elles reçoivent néanmoins HSTS via la règle `/(.*)`.
 */
export const ROUTES_WITH_OWN_CSP = [
  "/depot",
  "/depot/:path*",
  "/api/documents/:id",
  "/api/supplier-files/:id",
  "/api/whatsapp/drafts/:id/portal/files/:fileId",
] as const;

/** Convertit un motif Next simple en fragment regex (sans slash initial). */
function toRegexFragment(route: string): string {
  return route
    .slice(1)
    .split("/")
    .map((segment) =>
      segment === ":path*" ? ".*" : segment.startsWith(":") ? "[^/]+" : segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    )
    .join("/");
}

/** Source Next (path-to-regexp) : tout sauf les routes qui définissent déjà leur CSP. */
export const FRAME_ANCESTORS_SOURCE = `/((?!${ROUTES_WITH_OWN_CSP.map(toRegexFragment)
  .map((fragment) => (fragment.endsWith(".*") ? fragment : `${fragment}(?:/|$)`))
  .join("|")}).*)`;

/** Indique si un chemin reçoit la CSP `frame-ancestors` globale (même logique que la source Next). */
export function receivesGlobalFrameAncestors(pathname: string): boolean {
  return new RegExp(`^${FRAME_ANCESTORS_SOURCE}$`).test(pathname);
}

export function securityHeaderRules(): HeaderRule[] {
  return [
    // HSTS + en-têtes historiques sur toutes les routes, y compris /depot.
    { source: "/(.*)", headers: [...BASE_SECURITY_HEADERS, HSTS_HEADER] },
    // CSP frame-ancestors compatible Telegram, sauf routes qui définissent déjà leur CSP.
    { source: FRAME_ANCESTORS_SOURCE, headers: [FRAME_ANCESTORS_HEADER] },
  ];
}
