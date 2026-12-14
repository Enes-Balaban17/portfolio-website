const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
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

async function start() {
  const res = await request("/api/cms-auth?provider=github&scope=repo&site_id=evil.example");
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

async function complete(login = "Enes-Balaban17", push = true) {
  const { cookie, url } = await start();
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
