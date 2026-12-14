const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { createHash } = require("node:crypto");
const handler = require("../api/cms-auth.js");
const originalFetch = global.fetch;
const originalId = process.env.CMS_GITHUB_CLIENT_ID;
const originalSecret = process.env.CMS_GITHUB_CLIENT_SECRET;

beforeEach(() => {
  process.env.CMS_GITHUB_CLIENT_ID = "test-client";
  process.env.CMS_GITHUB_CLIENT_SECRET = "test-secret";
  global.fetch = async () => { throw new Error("Unexpected network request"); };
});
afterEach(() => {
  global.fetch = originalFetch;
  for (const [key, value] of Object.entries({ CMS_GITHUB_CLIENT_ID: originalId, CMS_GITHUB_CLIENT_SECRET: originalSecret })) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

async function request(url, cookie, method = "GET") {
  const res = { statusCode: 200, headers: {}, body: "", setHeader(key, value) { this.headers[key.toLowerCase()] = value; }, end(body = "") { this.body = body; } };
  await handler({ url, method, headers: { cookie } }, res);
  return res;
}

async function start(admin = false) {
  const res = await request("/api/cms-auth?provider=github&scope=repo&site_id=evil.example" + (admin ? "&login=admin" : ""));
  return { res, url: new URL(res.headers.location), cookie: res.headers["set-cookie"].split(";")[0] };
}

test("fails closed without provider configuration and rejects unsupported methods", async () => {
  delete process.env.CMS_GITHUB_CLIENT_SECRET;
  assert.equal((await request("/api/cms-auth?provider=github")).statusCode, 503);
  assert.equal((await request("/api/cms-auth", undefined, "POST")).statusCode, 405);
});

test("uses fixed callback, public repository scope, secure state cookie and PKCE", async () => {
  const { res, url, cookie } = await start();
  assert.equal(res.statusCode, 302);
  assert.equal(res.headers["cache-control"], "no-store");
  assert.match(res.headers["set-cookie"], /HttpOnly; Secure; SameSite=Lax; Max-Age=600/);
  assert.equal(url.origin, "https://github.com");
  assert.equal(url.searchParams.get("redirect_uri"), "https://enesbalaban.dev/api/cms-auth");
  assert.equal(url.searchParams.get("scope"), "public_repo");
  const session = JSON.parse(Buffer.from(cookie.split("=")[1], "base64url"));
  assert.equal(url.searchParams.get("state"), session.state);
  assert.equal(url.searchParams.get("code_challenge"), createHash("sha256").update(session.verifier).digest("base64url"));
});

test("rejects missing, mismatched, malformed, and expired state before contacting GitHub", async () => {
  const { cookie, url } = await start();
  const state = url.searchParams.get("state");
  assert.equal((await request(`/api/cms-auth?code=test&state=${state}`)).statusCode, 400);
  assert.equal((await request(`/api/cms-auth?code=test&state=${"0".repeat(64)}`, cookie)).statusCode, 400);
  assert.equal((await request("/api/cms-auth?code=test&state=short", cookie)).statusCode, 400);
  const session = JSON.parse(Buffer.from(cookie.split("=")[1], "base64url"));
  session.created -= 601000;
  const expired = cookie.split("=")[0] + "=" + Buffer.from(JSON.stringify(session)).toString("base64url");
  assert.equal((await request(`/api/cms-auth?code=test&state=${state}`, expired)).statusCode, 400);
});

test("denied authorization returns a controlled popup error and clears the cookie", async () => {
  const { cookie, url } = await start();
  const res = await request(`/api/cms-auth?error=access_denied&state=${url.searchParams.get("state")}`, cookie);
  assert.equal(res.statusCode, 400);
  assert.match(res.headers["set-cookie"], /Max-Age=0/);
  assert.match(res.body, /authorization:github:error:/);
});

async function complete(login = "Enes-Balaban17", push = true, admin = false) {
  const { cookie, url } = await start(admin);
  const calls = [];
  global.fetch = async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith("access_token")) return { ok: true, json: async () => ({ access_token: "unit-test-user-token" }) };
    if (url.endsWith("/user")) return { ok: true, json: async () => ({ login }) };
    return { ok: true, json: async () => ({ permissions: { push } }) };
  };
  const res = await request(`/api/cms-auth?code=test-code&state=${url.searchParams.get("state")}`, cookie);
  return { res, calls };
}

test("checks GitHub identity and repository write access before releasing a user token", async () => {
  const deniedUser = await complete("another-account");
  assert.equal(deniedUser.res.statusCode, 403);
  assert.equal(deniedUser.calls.length, 2);
  assert.doesNotMatch(deniedUser.res.body, /unit-test-user-token/);
  const deniedRepo = await complete("Enes-Balaban17", false);
  assert.equal(deniedRepo.res.statusCode, 403);
  assert.doesNotMatch(deniedRepo.res.body, /unit-test-user-token/);
  const { res, calls } = await complete();
  assert.equal(res.statusCode, 200);
  assert.equal(calls[2].url, "https://api.github.com/repos/Enes-Balaban17/portfolio-website");
  const exchange = JSON.parse(calls[0].options.body);
  assert.equal(exchange.client_secret, "test-secret");
  assert.match(exchange.code_verifier, /^[A-Za-z0-9_-]{43}$/);
  assert.match(res.body, /authorization:github:success:/);
  assert.doesNotMatch(res.body, /test-secret|test-code/);
});

test("popup only hands the token to its original opener at the exact site origin", async () => {
  const { res } = await complete();
  const script = res.body.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1];
  const sent = [];
  let listener;
  const opener = { postMessage: (...args) => sent.push(args) };
  const window = { opener, addEventListener: (_name, fn) => { listener = fn; }, removeEventListener() {} };
  vm.runInNewContext(script, { window });
  assert.deepEqual(sent[0], ["authorizing:github", "https://enesbalaban.dev"]);
  listener({ origin: "https://evil.example", source: opener, data: "authorizing:github" });
  listener({ origin: "https://enesbalaban.dev", source: {}, data: "authorizing:github" });
  assert.equal(sent.length, 1);
  listener({ origin: "https://enesbalaban.dev", source: opener, data: "authorizing:github" });
  assert.equal(sent.length, 2);
  assert.match(sent[1][0], /unit-test-user-token/);
  assert.equal(sent[1][1], "https://enesbalaban.dev");
});

test("upstream failures do not leak errors, secrets, or tokens", async () => {
  const { cookie, url } = await start();
  global.fetch = async () => { throw new Error("provider failure with test-secret"); };
  const res = await request(`/api/cms-auth?code=test&state=${url.searchParams.get("state")}`, cookie);
  assert.equal(res.statusCode, 502);
  assert.doesNotMatch(res.body, /test-secret|provider failure/);
});

test("standalone GitHub login creates a signed admin session without exposing a token", async () => {
  assert.equal((await request("/api/cms-auth?session=1")).statusCode, 401);
  const { res } = await complete("Enes-Balaban17", true, true);
  assert.equal(res.statusCode, 302);
  assert.equal(res.headers.location, "https://enesbalaban.dev/admin/index.html");
  assert.doesNotMatch(res.body, /unit-test-user-token/);
  const cookie = res.headers["set-cookie"][1].split(";")[0];
  const signedIn = await request("/api/cms-auth?session=1", cookie);
  assert.equal(signedIn.statusCode, 200);
  assert.deepEqual(JSON.parse(signedIn.body), { user: { login: "Enes-Balaban17" } });
  const value = cookie.split("=")[1].split(".")[0];
  const forged = cookie.replace(value, Buffer.from(JSON.stringify({ login: "Enes-Balaban17", expires: Date.now() + 999999999 })).toString("base64url"));
  assert.equal((await request("/api/cms-auth?session=1", forged)).statusCode, 401);
  const oldSecret = process.env.CMS_GITHUB_CLIENT_SECRET;
  process.env.CMS_GITHUB_CLIENT_SECRET = "rotated-secret";
  assert.equal((await request("/api/cms-auth?session=1", cookie)).statusCode, 401);
  process.env.CMS_GITHUB_CLIENT_SECRET = oldSecret;
});

test("logout requires the site origin and expires only the admin session cookie", async () => {
  const res = { statusCode: 200, headers: {}, setHeader(key, value) { this.headers[key.toLowerCase()] = value; }, end() {} };
  await handler({ url: "/api/cms-auth?logout=1", method: "POST", headers: { origin: "https://evil.example" } }, res);
  assert.equal(res.statusCode, 403);
  await handler({ url: "/api/cms-auth?logout=1", method: "POST", headers: { origin: "https://enesbalaban.dev" } }, res);
  assert.equal(res.statusCode, 204);
  assert.match(res.headers["set-cookie"], /__Host-portfolio-admin=.*Max-Age=0/);
});

test("dashboard uses GitHub without creating a Supabase client and shows bounded failures", async () => {
  const source = readFileSync(require.resolve("../admin/admin-auth.js"), "utf8");
  for (const status of [200, 401, 503]) {
    const classes = new Set(["admin-protected"]);
    const redirects = [];
    const events = [];
    const loading = { textContent: "Checking admin session...", appendChild() {} };
    const window = {
      location: { pathname: "/admin/index.html", href: "https://enesbalaban.dev/admin/index.html", replace: value => redirects.push(value) },
      dispatchEvent: event => events.push(event)
    };
    const document = {
      body: { classList: { contains: key => classes.has(key), add: key => classes.add(key), remove: key => classes.delete(key) } },
      querySelectorAll: () => [], querySelector: () => loading,
      createElement: () => ({}), addEventListener() {}
    };
    vm.runInNewContext(source, {
      window, document, AbortSignal, URLSearchParams, URL, setTimeout, clearTimeout,
      CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
      console: { error() {} },
      fetch: async url => { assert.equal(url, "/api/cms-auth?session=1"); return { status, ok: status === 200, json: async () => ({ user: { login: "Enes-Balaban17" } }) }; }
    });
    await window.AdminAuth.requireAuth();
    if (status === 200) {
      assert.equal(classes.has("is-authenticated"), true);
      assert.equal(events[0].detail.client, null);
    } else {
      assert.equal(classes.has("is-authenticated"), false);
      if (status === 401) assert.match(redirects[0], /^login.html\?/);
      else assert.match(loading.textContent, /Sign-in could not complete/);
    }
  }
});
