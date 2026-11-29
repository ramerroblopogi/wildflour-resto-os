(function () {
  "use strict";

  var toggle = document.querySelector("[data-sidebar-toggle]");
  var sidebar = document.querySelector("[data-sidebar]");
  var scrim = document.querySelector("[data-sidebar-scrim]");

  function closeSidebar() {
    if (!sidebar) return;
    sidebar.classList.remove("is-open");
    if (scrim) scrim.classList.remove("is-open");
    if (toggle) toggle.setAttribute("aria-expanded", "false");
  }

  if (toggle && sidebar) {
    toggle.addEventListener("click", function () {
      var open = sidebar.classList.toggle("is-open");
      if (scrim) scrim.classList.toggle("is-open", open);
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
    });
  }

  // Confirmation for sensitive forms, on every page.
  document.addEventListener("submit", function (event) {
    var form = event.target;
    if (!form || !form.matches("[data-confirm]")) return;
    if (!window.confirm(form.getAttribute("data-confirm") || "Continue?")) {
      event.preventDefault();
    }
  });

  // Import screen: read a chosen CSV into the textarea so the upload needs no
  // multipart parser (and therefore no extra dependency).
  var csvFile = document.querySelector("[data-csv-file]");

  if (csvFile) {
    csvFile.addEventListener("change", function () {
      var file = csvFile.files && csvFile.files[0];
      if (!file) return;

      var textarea = document.getElementById(csvFile.getAttribute("data-csv-file"));
      var nameField = document.getElementById(csvFile.getAttribute("data-csv-name"));
      if (nameField) nameField.value = file.name;
      if (!textarea) return;

      var reader = new FileReader();
      reader.onload = function () {
        textarea.value = String(reader.result || "");
      };
      reader.readAsText(file, "utf-8");
    });
  }

  if (scrim) scrim.addEventListener("click", closeSidebar);

  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape") closeSidebar();
  });

  // Live queues (POS order list, reservation calendar) mark their container
  // with data-auto-refresh="<seconds>". The page re-renders itself so the
  // server-rendered rows stay the single source of truth; it never does so
  // while the tab is hidden or a form control has focus.
  var liveRegion = document.querySelector("[data-auto-refresh]");

  if (liveRegion) {
    var seconds = Number(liveRegion.getAttribute("data-auto-refresh"));
    // Filters live in the query string, so a reload keeps them; the scroll
    // position is the only thing a refresh would otherwise lose. Remember it
    // per URL so the queue does not jump to the top every 30 seconds.
    var scrollKey = "wf:scroll:" + window.location.pathname + window.location.search;

    try {
      var savedScroll = window.sessionStorage.getItem(scrollKey);
      if (savedScroll !== null) window.scrollTo(0, Number(savedScroll) || 0);
    } catch (error) {
      /* storage blocked: the page just opens at the top */
    }

    window.addEventListener("pagehide", function () {
      try {
        window.sessionStorage.setItem(scrollKey, String(window.scrollY || 0));
      } catch (error) {
        /* storage blocked: nothing to remember */
      }
    });

    if (isFinite(seconds) && seconds >= 5) {
      window.setInterval(function () {
        if (document.hidden) return;
        var active = document.activeElement;
        var tag = active && active.tagName ? active.tagName : "";
        if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
        window.location.reload();
      }, seconds * 1000);
    }
  }

  // Password visibility: works without JS (the field stays masked).
  var toggles = document.querySelectorAll("[data-password-toggle]");

  Array.prototype.forEach.call(toggles, function (button) {
    var target = document.getElementById(button.getAttribute("data-password-toggle"));
    if (!target) return;

    button.addEventListener("click", function () {
      var revealing = target.type === "password";
      target.type = revealing ? "text" : "password";
      button.textContent = revealing ? "Hide" : "Show";
      button.setAttribute("aria-pressed", revealing ? "true" : "false");
      button.setAttribute("aria-label", revealing ? "Hide password" : "Show password");
    });
  });
})();
