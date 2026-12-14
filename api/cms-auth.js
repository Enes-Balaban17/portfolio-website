const { randomBytes, createHash, createHmac, timingSafeEqual } = require("node:crypto");

const origin = "https://enesbalaban.dev";
const callbackUrl = origin + "/api/cms-auth";
const cookieName = "__Host-cms-oauth";
const repository = "Enes-Balaban17/portfolio-website";
const adminCookie = "__Host-portfolio-admin";

function readCookie(req, name) {
  return (req.headers.cookie || "").split(";").map(part => part.trim())
    .find(part => part.startsWith(name + "="))?.slice(name.length + 1);
}

function signature(value, secret) {
  return createHmac("sha256", secret).update("portfolio-admin-session:" + value).digest("hex");
}

function adminSession(req, secret) {
  try {
    const [value, mac] = readCookie(req, adminCookie).split(".");
    if (!/^[a-f0-9]{64}$/.test(mac) || !timingSafeEqual(Buffer.from(mac), Buffer.from(signature(value, secret)))) return null;
    const data = JSON.parse(Buffer.from(value, "base64url").toString());
    return data.login === "Enes-Balaban17" && data.expires > Date.now() ? data : null;
  } catch { return null; }
}

function cookie(value, maxAge) {
  return `${cookieName}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

function popup(res, status, payload) {
  const nonce = randomBytes(18).toString("base64");
  const message = "authorization:github:" + status + ":" + JSON.stringify(payload);
  // Escape HTML delimiters even though provider errors are never interpolated here.
  const encoded = JSON.stringify(message).replace(/</g, "\\u003c");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Content-Security-Policy", `default-src 'none'; script-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'`);
  res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><title>CMS sign-in</title><p>Return to the content editor. If this window stays open, close it and try signing in again.</p><script nonce="${nonce}">
if (window.opener) {
  var target = ${JSON.stringify(origin)};
  function receive(event) {
    if (event.origin !== target || event.source !== window.opener || event.data !== 'authorizing:github') return;
    window.removeEventListener('message', receive);
    window.opener.postMessage(${encoded}, target);
  }
  window.addEventListener('message', receive);
  window.opener.postMessage('authorizing:github', target);
}
</script></html>`);
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const query = new URL(req.url, origin).searchParams;
  if (query.has("logout") && req.method === "POST") {
    if (req.headers.origin !== origin) {
      res.statusCode = 403;
      return res.end("Invalid origin");
    }
    res.setHeader("Set-Cookie", `${adminCookie}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
    res.statusCode = 204;
    return res.end();
  }
  if (req.method !== "GET") {
    res.statusCode = 405;
    res.setHeader("Allow", "GET");
    return res.end("Method not allowed");
  }
  const clientId = process.env.CMS_GITHUB_CLIENT_ID;
  const clientSecret = process.env.CMS_GITHUB_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    res.statusCode = 503;
    return res.end("CMS GitHub sign-in is not configured. Set the CMS OAuth credentials in Vercel and redeploy.");
  }
  if (query.has("session")) {
    const session = adminSession(req, clientSecret);
    res.setHeader("Content-Type", "application/json");
    res.statusCode = session ? 200 : 401;
    return res.end(JSON.stringify(session ? { user: { login: session.login } } : { error: "Sign in with GitHub" }));
  }
  if (!query.has("code") && !query.has("state") && !query.has("error")) {
    if (query.get("provider") !== "github") {
      res.statusCode = 400;
      return res.end("Unsupported sign-in provider");
    }
    const state = randomBytes(32).toString("hex");
    const verifier = randomBytes(32).toString("base64url");
    const session = Buffer.from(JSON.stringify({ state, verifier, created: Date.now(), admin: query.get("login") === "admin" })).toString("base64url");
    res.setHeader("Set-Cookie", cookie(session, 600));
    const url = new URL("https://github.com/login/oauth/authorize");
    url.search = new URLSearchParams({
      client_id: clientId, redirect_uri: callbackUrl, scope: "public_repo", state,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256", login: "Enes-Balaban17"
    }).toString();
    res.statusCode = 302;
    res.setHeader("Location", url.href);
    return res.end();
  }
  res.setHeader("Set-Cookie", cookie("", 0));
  let session;
  try {
    const value = (req.headers.cookie || "").split(";").map(part => part.trim())
      .find(part => part.startsWith(cookieName + "="));
    session = JSON.parse(Buffer.from(value.slice(cookieName.length + 1), "base64url").toString());
    const state = query.get("state") || "";
    const age = Date.now() - session.created;
    if (!/^[a-f0-9]{64}$/.test(session.state) || !/^[a-f0-9]{64}$/.test(state) ||
        !/^[A-Za-z0-9_-]{43}$/.test(session.verifier) || !Number.isFinite(age) || age < 0 || age > 600000 ||
        !timingSafeEqual(Buffer.from(state), Buffer.from(session.state))) throw new Error("Invalid state");
  } catch {
    res.statusCode = 400;
    return popup(res, "error", { message: "Sign-in expired or could not be verified. Start again from the CMS." });
  }
  if (query.has("error") || !query.get("code")) {
    res.statusCode = 400;
    return popup(res, "error", { message: "GitHub sign-in was cancelled. You can try again from the CMS." });
  }
  try {
    const response = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret,
        code: query.get("code"), redirect_uri: callbackUrl, code_verifier: session.verifier }),
      signal: AbortSignal.timeout(10000)
    });
    const data = await response.json();
    if (!response.ok || data.error || typeof data.access_token !== "string") throw new Error("Exchange failed");
    const headers = { Authorization: `Bearer ${data.access_token}`, Accept: "application/vnd.github+json", "User-Agent": "portfolio-cms" };
    const userResponse = await fetch("https://api.github.com/user", { headers, signal: AbortSignal.timeout(10000) });
    const user = await userResponse.json();
    if (!userResponse.ok || user.login?.toLowerCase() !== "enes-balaban17") {
      res.statusCode = 403;
      return popup(res, "error", { message: "Sign in with the portfolio owner's GitHub account." });
    }
    const repoResponse = await fetch(`https://api.github.com/repos/${repository}`, { headers, signal: AbortSignal.timeout(10000) });
    const repo = await repoResponse.json();
    if (!repoResponse.ok || repo.permissions?.push !== true) {
      res.statusCode = 403;
      return popup(res, "error", { message: "Your GitHub account needs write access to the portfolio repository." });
    }
    const value = Buffer.from(JSON.stringify({ login: "Enes-Balaban17", expires: Date.now() + 8 * 60 * 60 * 1000 })).toString("base64url");
    res.setHeader("Set-Cookie", [cookie("", 0), `${adminCookie}=${value}.${signature(value, clientSecret)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=28800`]);
    if (session.admin) {
      res.statusCode = 302;
      res.setHeader("Location", origin + "/admin/index.html");
      return res.end();
    }
    return popup(res, "success", { token: data.access_token, provider: "github" });
  } catch {
    res.statusCode = 502;
    return popup(res, "error", { message: "GitHub sign-in could not complete. Please try again." });
  }
};
