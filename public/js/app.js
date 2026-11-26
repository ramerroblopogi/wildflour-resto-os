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
