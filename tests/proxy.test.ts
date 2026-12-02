import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { NextRequest } from "next/server";
import { proxy, config as proxyConfig } from "../src/proxy.ts";
import { GET as siteRouteGet } from "../src/app/site/[treeTxId]/[[...path]]/route.ts";
import { DEPLOYED_TABLE_PDA } from "../src/lib/iqpages/constants.ts";

const GATEWAY_URL = "https://gateway.iqlabs.dev";
const OWNER = "11111111111111111111111111111111";
const COMMIT_PDA = "u9fxxHbYY2FCrgAnpbSMadJS26cpjEjM6GdxSGKUUwj";
const VICTIM_TREE_TX = "5".repeat(88);
const ATTACKER_TREE_TX = "9".repeat(88);
const ATTACKER_PDA = "22222222222222222222222222222222";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeRequest(url: string, headers: Record<string, string> = {}): NextRequest {
  const parsed = new URL(url);
  return new NextRequest(url, {
    headers: { host: parsed.host, ...headers },
  });
}

function installGatewayMock(
  routes: Record<string, () => Response>,
): { calls: string[] } {
  const calls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push(url);
    const handler = routes[url];
    if (!handler) return new Response("not found", { status: 404 });
    return handler();
  }) as typeof fetch;
  return { calls };
}

function exampleSiteGatewayRoutes(): Record<string, () => Response> {
  return {
    [`${GATEWAY_URL}/sns/example/pointer`]: () => jsonResponse({ pointer: COMMIT_PDA }),
    [`${GATEWAY_URL}/sns/example.sol/pointer`]: () => jsonResponse({ pointer: COMMIT_PDA }),
    [`${GATEWAY_URL}/table/${COMMIT_PDA}/meta`]: () =>
      jsonResponse({ name: `git_commits:${OWNER}:site` }),
    [`${GATEWAY_URL}/table/${DEPLOYED_TABLE_PDA}/rows?limit=1000`]: () =>
      jsonResponse({ rows: [{ id: `${OWNER}:site`, owner: OWNER, repo: "site" }] }),
    [`${GATEWAY_URL}/table/${COMMIT_PDA}/rows?limit=20`]: () =>
      jsonResponse({ rows: [{ treeTxId: VICTIM_TREE_TX, __signer: OWNER }] }),
    [`${GATEWAY_URL}/site/${VICTIM_TREE_TX}/manifest`]: () =>
      jsonResponse({
        indexPath: "index.html",
        files: {
          "index.html": "tx1",
          "assets/app.js": "tx2",
          "sitemap.xml": "tx3",
        },
      }),
  };
}

test("proxy matcher intercepts /site, /table, /api while skipping _next and favicon", () => {
  const pattern = new RegExp(`^${proxyConfig.matcher[0]}$`);
  assert.equal(pattern.test(`/site/${ATTACKER_TREE_TX}`), true);
  assert.equal(pattern.test(`/site/${ATTACKER_TREE_TX}/index.html`), true);
  assert.equal(pattern.test("/table"), true);
  assert.equal(pattern.test("/api/health"), true);
  assert.equal(pattern.test("/"), true);
  assert.equal(pattern.test("/assets/app.js"), true);
  assert.equal(pattern.test("/_next/static/chunk.js"), false);
  assert.equal(pattern.test("/favicon.ico"), false);
});

test("blocks direct /site/*, /table/*, and /api/* requests on *.sol.site and *.sol hosts with 404", async () => {
  const { calls } = installGatewayMock(exampleSiteGatewayRoutes());

  const blockedUrls = [
    `https://example.sol.site/site/${ATTACKER_TREE_TX}`,
    `https://example.sol.site/site/${ATTACKER_TREE_TX}/index.html`,
    "https://example.sol.site/site",
    `https://example.sol.site//site/${ATTACKER_TREE_TX}`,
    `https://example.sol.site/SITE/${ATTACKER_TREE_TX}`,
    `https://example.sol.site/%73ite/${ATTACKER_TREE_TX}`,
    `https://example.sol.site/site%2F${ATTACKER_TREE_TX}`,
    `https://example.sol.site./site/${ATTACKER_TREE_TX}`,
    `https://sub.example.sol.site/site/${ATTACKER_TREE_TX}`,
    `https://example.sol/site/${ATTACKER_TREE_TX}`,
    "https://example.sol.site/table",
    "https://example.sol.site/table/rows",
    "https://example.sol.site/api/status",
  ];

  for (const url of blockedUrls) {
    const res = await proxy(makeRequest(url));
    assert.equal(res.status, 404, `expected 404 for ${url}`);
    assert.equal(res.headers.get("x-middleware-rewrite"), null, `expected no rewrite for ${url}`);
  }
  assert.equal(calls.length, 0, "blocked requests must not trigger upstream gateway calls");
});

test("blocks encoded path traversal attempts on *.sol.site hosts and in /site route handler", async () => {
  const { calls } = installGatewayMock(exampleSiteGatewayRoutes());

  for (const url of [
    `https://example.sol.site/..%2f${ATTACKER_TREE_TX}/evil.html`,
    `https://example.sol.site/%2e%2e%2f${ATTACKER_TREE_TX}/evil.html`,
    `https://example.sol.site/%2e%2e%5c${ATTACKER_TREE_TX}/evil.html`,
    `https://example.sol.site/a/..%2f..%2f${ATTACKER_TREE_TX}/evil.html`,
  ]) {
    const res = await proxy(makeRequest(url));
    assert.equal(res.status, 404, `expected 404 for ${url}`);
  }
  assert.equal(calls.length, 0);

  const directTraversal = await siteRouteGet(
    new Request(`https://browser.iqlabs.dev/site/${VICTIM_TREE_TX}/../${ATTACKER_TREE_TX}/evil.html`),
    { params: Promise.resolve({ treeTxId: VICTIM_TREE_TX, path: ["..", ATTACKER_TREE_TX, "evil.html"] }) },
  );
  assert.equal(directTraversal.status, 404);

  const encodedSlashTraversal = await siteRouteGet(
    new Request(`https://browser.iqlabs.dev/site/${VICTIM_TREE_TX}/..%2f${ATTACKER_TREE_TX}`),
    { params: Promise.resolve({ treeTxId: VICTIM_TREE_TX, path: [`../${ATTACKER_TREE_TX}`] }) },
  );
  assert.equal(encodedSlashTraversal.status, 404);
  assert.equal(calls.length, 0);
});

test("unresolved *.sol.site does not fall through to path-based /{ident} site rewriting", async () => {
  installGatewayMock({
    [`${GATEWAY_URL}/sns/attacker.sol/pointer`]: () => jsonResponse({ pointer: ATTACKER_PDA }),
    [`${GATEWAY_URL}/table/${ATTACKER_PDA}/meta`]: () =>
      jsonResponse({ name: `git_commits:${OWNER}:evil` }),
    [`${GATEWAY_URL}/table/${DEPLOYED_TABLE_PDA}/rows?limit=1000`]: () =>
      jsonResponse({ rows: [{ id: `${OWNER}:evil`, owner: OWNER, repo: "evil" }] }),
    [`${GATEWAY_URL}/table/${ATTACKER_PDA}/rows?limit=20`]: () =>
      jsonResponse({ rows: [{ treeTxId: ATTACKER_TREE_TX, __signer: OWNER }] }),
    [`${GATEWAY_URL}/site/${ATTACKER_TREE_TX}/manifest`]: () =>
      jsonResponse({ indexPath: "index.html", files: { "index.html": "tx" } }),
  });

  const res = await proxy(makeRequest("https://unconfigured.sol.site/attacker.sol"));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-middleware-next"), "1");
  assert.equal(res.headers.get("x-middleware-rewrite"), null);
});

test("normal https://example.sol.site/ and asset paths still route cleanly", async () => {
  installGatewayMock({
    ...exampleSiteGatewayRoutes(),
    [`${GATEWAY_URL}/sns/nubs/pointer`]: () =>
      jsonResponse({ pointer: `gateway.iqlabs.dev/site/${VICTIM_TREE_TX}/index.html` }),
  });

  const rootRes = await proxy(
    makeRequest("https://example.sol.site/", { "x-iqpages-ident": "evil" }),
  );
  assert.equal(rootRes.status, 200);
  assert.equal(
    rootRes.headers.get("x-middleware-rewrite"),
    `https://example.sol.site/site/${VICTIM_TREE_TX}/index.html`,
  );
  assert.equal(rootRes.headers.get("x-middleware-request-x-iqpages-ident"), null);

  const assetRes = await proxy(makeRequest("https://example.sol.site/assets/app.js"));
  assert.equal(assetRes.status, 200);
  assert.equal(
    assetRes.headers.get("x-middleware-rewrite"),
    `https://example.sol.site/site/${VICTIM_TREE_TX}/assets/app.js`,
  );

  // Files whose names merely start with "site" (like /sitemap.xml) still route.
  const sitemapRes = await proxy(makeRequest("https://example.sol.site/sitemap.xml"));
  assert.equal(sitemapRes.status, 200);
  assert.equal(
    sitemapRes.headers.get("x-middleware-rewrite"),
    `https://example.sol.site/site/${VICTIM_TREE_TX}/sitemap.xml`,
  );

  // Direct /site/<sig> pointer (nubs model) still routes root and assets.
  const directRoot = await proxy(makeRequest("https://nubs.sol.site/"));
  assert.equal(
    directRoot.headers.get("x-middleware-rewrite"),
    `https://nubs.sol.site/site/${VICTIM_TREE_TX}/index.html`,
  );
  const directAsset = await proxy(makeRequest("https://nubs.sol.site/sprites/hero.png"));
  assert.equal(
    directAsset.headers.get("x-middleware-rewrite"),
    `https://nubs.sol.site/site/${VICTIM_TREE_TX}/sprites/hero.png`,
  );
});

test("https://browser.iqlabs.dev/site/<tx> and own-host routes still work untouched", async () => {
  const { calls } = installGatewayMock({
    ...exampleSiteGatewayRoutes(),
    [`${GATEWAY_URL}/site/${VICTIM_TREE_TX}/assets/app.js`]: () =>
      new Response("console.log('ok');", {
        status: 200,
        headers: { "content-type": "application/javascript" },
      }),
  });

  const directSite = await proxy(
    makeRequest(`https://browser.iqlabs.dev/site/${VICTIM_TREE_TX}/index.html`, {
      referer: "https://browser.iqlabs.dev/example.sol",
    }),
  );
  assert.equal(directSite.status, 200);
  assert.equal(directSite.headers.get("x-middleware-next"), "1");
  assert.equal(directSite.headers.get("x-middleware-rewrite"), null);
  assert.equal(calls.length, 0, "own-host /site should pass through without Case 2 lookup");

  const tableRes = await proxy(makeRequest("https://browser.iqlabs.dev/table"));
  assert.equal(tableRes.status, 200);
  assert.equal(tableRes.headers.get("x-middleware-next"), "1");
  assert.equal(tableRes.headers.get("x-middleware-rewrite"), null);

  // Path-based browser.iqlabs.dev/<ident> still rewrites and sets x-iqpages-ident.
  const pathIdentRes = await proxy(makeRequest("https://browser.iqlabs.dev/example.sol"));
  assert.equal(pathIdentRes.status, 200);
  assert.equal(
    pathIdentRes.headers.get("x-middleware-rewrite"),
    `https://browser.iqlabs.dev/site/${VICTIM_TREE_TX}/index.html`,
  );
  assert.equal(pathIdentRes.headers.get("x-middleware-request-x-iqpages-ident"), "example.sol");

  // Direct /site route handler still replays legitimate gateway responses.
  const routeRes = await siteRouteGet(
    new Request(`https://browser.iqlabs.dev/site/${VICTIM_TREE_TX}/assets/app.js`),
    { params: Promise.resolve({ treeTxId: VICTIM_TREE_TX, path: ["assets", "app.js"] }) },
  );
  assert.equal(routeRes.status, 200);
  assert.equal(await routeRes.text(), "console.log('ok');");
});
