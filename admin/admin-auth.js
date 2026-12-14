(function () {
  "use strict";

  var defaultAdminConfig = {
    supabaseUrl: "https://ufcvdlidsdrcdnjswocj.supabase.co",
    publishableKey: "sb_publishable_2qSMGPoQ9199wxowxnywDQ_ez2jsaj8",
    allowedAdminEmails: ["balabanenes111@icloud.com"],
    messagesTable: "contact_messages"
  };
  var adminConfig = Object.assign({}, defaultAdminConfig, window.PORTFOLIO_ADMIN_CONFIG || {});
  var supabaseClient = null;
  var useGitHub = !/\/(messages|supabase-login)\.html$/.test(window.location.pathname);

  function githubSession() {
    return fetch("/api/cms-auth?session=1", { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(12000) })
      .then(function (response) {
        if (response.status === 401) return null;
        if (!response.ok) throw new Error("GitHub admin sign-in is unavailable. Please try again.");
        return response.json();
      });
  }

  function showAuthError(error) {
    var target = document.querySelector(".admin-auth-loading") || document.querySelector("[data-admin-login-status]");
    if (target) {
      target.textContent = "Sign-in could not complete. Check your connection and try again. ";
      var retry = document.createElement("a");
      retry.href = useGitHub ? "login.html" : "supabase-login.html";
      retry.textContent = "Return to sign-in";
      target.appendChild(retry);
    }
    console.error("Admin sign-in failed.", error);
  }

  function boundedSession() {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { reject(new Error("Session check timed out")); }, 12000);
      Promise.resolve().then(function () { return getClient().auth.getSession(); })
        .then(resolve, reject).finally(function () { clearTimeout(timer); });
    });
  }

  function getClient() {
    if (supabaseClient) {
      return supabaseClient;
    }

    if (!window.supabase || typeof window.supabase.createClient !== "function") {
      throw new Error("Supabase client library did not load.");
    }

    supabaseClient = window.supabase.createClient(adminConfig.supabaseUrl, adminConfig.publishableKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true
      }
    });
    return supabaseClient;
  }

  function allowedAdminEmails() {
    return (adminConfig.allowedAdminEmails || [])
      .map(function (email) {
        return String(email || "").trim().toLowerCase();
      })
      .filter(Boolean);
  }

  function isAllowedAdminEmail(email) {
    var allowed = allowedAdminEmails();
    if (!allowed.length) {
      return true;
    }

    return allowed.indexOf(String(email || "").trim().toLowerCase()) !== -1;
  }

  function loginUrl() {
    return (useGitHub ? "login.html" : "supabase-login.html") + "?redirect=" + encodeURIComponent(window.location.href);
  }

  function dashboardUrl() {
    var params = new URLSearchParams(window.location.search);
    var redirect = params.get("redirect");

    if (!redirect) {
      return "index.html";
    }

    try {
      var target = new URL(redirect, window.location.origin);
      if (target.origin === window.location.origin && target.pathname.indexOf("/admin/") !== -1) {
        return target.href;
      }
    } catch (error) {
      console.warn("Ignored invalid admin redirect URL.", error);
      return "index.html";
    }

    return "index.html";
  }

  function setStatus(target, message, state) {
    if (!target) {
      return;
    }

    target.textContent = message || "";
    target.dataset.state = state || "";
  }

  function revealProtectedContent(session) {
    document.body.classList.add("is-authenticated");
    document.body.classList.remove("auth-loading");

    document.querySelectorAll("[data-admin-user-email]").forEach(function (element) {
      element.textContent = session.user && session.user.email ? session.user.email : "Signed in";
    });

    window.dispatchEvent(new CustomEvent("admin:authenticated", {
      detail: {
        client: useGitHub ? null : getClient(),
        config: adminConfig,
        session: session
      }
    }));
  }

  function redirectToLogin() {
    if (document.body.classList.contains("admin-login-page")) {
      return;
    }

    window.location.replace(loginUrl());
  }

  function handleDeniedSession() {
    getClient().auth.signOut().catch(function (error) {
      console.error("Disallowed admin session could not be cleared.", error);
    }).finally(function () {
      window.location.replace("login.html?error=not_allowed");
    });
    return null;
  }

  function requireAuth() {
    if (useGitHub) {
      return githubSession().then(function (result) {
        if (!result) { redirectToLogin(); return null; }
        var session = { user: { email: result.user.login } };
        revealProtectedContent(session);
        return { session: session };
      }).catch(showAuthError);
    }
    return boundedSession()
      .then(function (sessionResponse) {
        if (sessionResponse.error) {
          throw sessionResponse.error;
        }

        var adminSession = sessionResponse.data.session;
        if (!adminSession) {
          redirectToLogin();
          return null;
        }

        if (!isAllowedAdminEmail(adminSession.user && adminSession.user.email)) {
          return handleDeniedSession();
        }

        revealProtectedContent(adminSession);
        return {
          client: getClient(),
          config: adminConfig,
          session: adminSession
        };
      })
      .catch(function (error) {
        showAuthError(error);
        return null;
      });
  }

  function initLogout() {
    document.querySelectorAll("[data-admin-logout]").forEach(function (button) {
      button.addEventListener("click", function () {
        button.disabled = true;
        if (useGitHub) {
          fetch("/api/cms-auth?logout=1", { method: "POST", credentials: "same-origin", signal: AbortSignal.timeout(12000) })
            .then(function (response) {
              if (!response.ok) throw new Error("Logout failed");
              window.location.replace("login.html");
            }).catch(function (error) { button.disabled = false; showAuthError(error); });
          return;
        }
        getClient().auth.signOut().catch(function (error) {
          console.error("Admin logout failed.", error);
        }).finally(function () {
          window.location.replace("login.html");
        });
      });
    });
  }

  function initLoginForm() {
    var form = document.querySelector("[data-admin-login-form]");
    if (!form) {
      return;
    }

    var status = document.querySelector("[data-admin-login-status]");
    var submit = document.querySelector("[data-admin-login-submit]");
    var params = new URLSearchParams(window.location.search);

    if (params.get("error") === "not_allowed") {
      setStatus(status, "This account is signed in, but it is not configured as an allowed admin.", "error");
    }

    boundedSession().then(function (sessionResponse) {
      var adminSession = sessionResponse.data && sessionResponse.data.session;
      if (adminSession && isAllowedAdminEmail(adminSession.user && adminSession.user.email)) {
        window.location.replace(dashboardUrl());
      }
    }).catch(function (error) {
      console.error("Existing admin session check failed.", error);
    });

    form.addEventListener("submit", function (event) {
      event.preventDefault();

      var email = form.elements.email.value.trim();
      var password = form.elements.password.value;

      if (!email || !password) {
        setStatus(status, "Email and password are required.", "error");
        return;
      }

      submit.disabled = true;
      submit.textContent = "Signing in...";
      setStatus(status, "Signing in...", "loading");

      getClient().auth.signInWithPassword({
        email: email,
        password: password
      }).then(function (loginResponse) {
        if (loginResponse.error) {
          throw loginResponse.error;
        }

        if (!isAllowedAdminEmail(loginResponse.data.user && loginResponse.data.user.email)) {
          return handleDeniedSession();
        }

        setStatus(status, "Login successful. Opening dashboard...", "success");
        window.location.replace(dashboardUrl());
        return null;
      }).catch(function (error) {
        setStatus(status, error.message || "Login failed.", "error");
      }).finally(function () {
        submit.disabled = false;
        submit.textContent = "Login";
      });
    });
  }

  window.AdminAuth = {
    config: adminConfig,
    getClient: getClient,
    isAllowedAdminEmail: isAllowedAdminEmail,
    requireAuth: requireAuth
  };

  document.addEventListener("DOMContentLoaded", function () {
    if (useGitHub && document.body.classList.contains("admin-login-page")) {
      githubSession().then(function (session) {
        if (session) window.location.replace(dashboardUrl());
      }).catch(showAuthError);
    }
    initLoginForm();
    initLogout();

    if (document.body.classList.contains("admin-protected")) {
      requireAuth();
    }
  });
})();
