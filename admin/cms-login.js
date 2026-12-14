(function () {
  "use strict";

  var isLocal = ["127.0.0.1", "localhost", "::1", "[::1]"].indexOf(window.location.hostname) !== -1;
  var decapLoading = false;

  function setStatus(message, state) {
    var status = document.querySelector("[data-cms-status]");
    if (status) {
      status.textContent = message;
      status.dataset.state = state;
    }
  }

  function loadDecapCms() {
    if (decapLoading) return;
    decapLoading = true;
    setStatus(isLocal ? "Connecting to the local Decap proxy. Keep npx decap-server running." : "Loading the GitHub content editor...", "loading");
    var script = document.createElement("script");
    script.src = "https://unpkg.com/decap-cms@^3.0.0/dist/decap-cms.js";
    script.async = true;
    script.addEventListener("load", function () {
      setStatus(isLocal ? "Local editor ready." : "Editor ready. Choose Login with GitHub below. Allow popups if prompted.", "success");
    }, { once: true });
    script.addEventListener("error", function () {
      decapLoading = false;
      setStatus("The editor could not load. Check your connection and reload this page.", "error");
    }, { once: true });
    document.body.appendChild(script);
  }

  // Supabase still protects the admin hub and private message access.
  window.addEventListener("admin:authenticated", loadDecapCms, { once: true });
}());
