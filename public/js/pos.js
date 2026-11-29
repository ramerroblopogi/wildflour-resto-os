/*
 * Wildflour POS — progressive enhancement only.
 * All money is recalculated on the server; this file only previews totals and
 * makes the till faster to operate. CSP forbids inline scripts, so everything
 * is wired here.
 */
(function () {
  "use strict";

  function php(value) {
    var amount = Number(value);
    if (!isFinite(amount)) amount = 0;
    return "₱" + amount.toLocaleString("en-PH", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }

  function round2(value) {
    return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
  }

  /* ── Print button ─────────────────────────────────────────────────────── */
  var printButton = document.querySelector("[data-print]");
  if (printButton) {
    var printError = document.querySelector("[data-print-error]");
    var printTimer = null;

    var startPrint = function () {
      if (printTimer) window.clearTimeout(printTimer);
      printButton.disabled = true;
      printButton.textContent = "Preparing…";
      if (printError) printError.hidden = true;
      /* Let the disabled state paint before the modal print dialog blocks JS. */
      window.setTimeout(function () {
        try {
          window.print();
        } catch (error) {
          if (printError) printError.hidden = false;
        } finally {
          printButton.disabled = false;
          printButton.textContent = "Print receipt";
        }
      }, 120);
    };

    printButton.addEventListener("click", startPrint);

    /* ?print=1 opens the dialog on arrival; the button stays as the fallback
       when a browser refuses to print without a user gesture. */
    if (document.body.getAttribute("data-auto-print") === "1") {
      printTimer = window.setTimeout(startPrint, 300);
    }
  }

  /* ── Confirmation dialogs ─────────────────────────────────────────────── */
  document.addEventListener("submit", function (event) {
    var form = event.target;
    if (!form || !form.matches("[data-confirm]")) return;
    var message = form.getAttribute("data-confirm") || "Continue?";
    if (!window.confirm(message)) event.preventDefault();
  });

  /* ── Cart (new order screen) ──────────────────────────────────────────── */
  var cartForm = document.getElementById("pos-cart-form");
  if (cartForm) {
    var rowsHost = cartForm.querySelector("[data-cart-rows]");
    var emptyState = cartForm.querySelector("[data-cart-empty]");
    var hiddenInput = cartForm.querySelector("[data-cart-input]");
    var submitButton = cartForm.querySelector("[data-cart-submit]");
    var countBadge = document.querySelector("[data-cart-count]");
    var subtotalOut = cartForm.querySelector("[data-cart-subtotal]");
    var vatOut = cartForm.querySelector("[data-cart-vat]");
    var totalOut = cartForm.querySelector("[data-cart-total]");
    var taxRate = Number(cartForm.getAttribute("data-tax-rate")) || 0;
    var serviceRate = Number(cartForm.getAttribute("data-service-rate")) || 0;

    var items = [];
    var nextKey = 1;

    function totals() {
      var subtotal = 0;
      var taxable = 0;
      items.forEach(function (item) {
        var line = round2(Number(item.price) * item.quantity);
        subtotal += line;
        if (item.taxable) taxable += line;
      });
      subtotal = round2(subtotal);
      var vat = taxRate > 0 ? round2((taxable * taxRate) / (100 + taxRate)) : 0;
      var service = serviceRate > 0 ? round2((subtotal * serviceRate) / 100) : 0;
      return { subtotal: subtotal, vat: vat, service: service, total: round2(subtotal + service) };
    }

    function render() {
      rowsHost.innerHTML = "";
      if (!items.length) {
        var empty = document.createElement("div");
        empty.className = "wf-pos-cart-empty";
        empty.setAttribute("data-cart-empty", "");
        empty.textContent = "Tap a menu item to add it to the order.";
        rowsHost.appendChild(empty);
      }

      items.forEach(function (item) {
        var row = document.createElement("div");
        row.className = "wf-pos-cart-row";
        row.setAttribute("data-cart-row", String(item.key));

        var info = document.createElement("div");
        info.className = "wf-pos-cart-info";
        var name = document.createElement("span");
        name.className = "wf-pos-cart-name";
        name.textContent = item.name;
        var price = document.createElement("span");
        price.className = "wf-pos-cart-price";
        price.textContent = php(item.price) + " each";
        info.appendChild(name);
        info.appendChild(price);

        var controls = document.createElement("div");
        controls.className = "wf-pos-qty";
        [
          { label: "−", delta: -1, title: "Remove one" },
          { label: "+", delta: 1, title: "Add one" },
        ].forEach(function (entry) {
          var button = document.createElement("button");
          button.type = "button";
          button.className = "wf-pos-qty-btn";
          button.textContent = entry.label;
          button.title = entry.title;
          button.setAttribute("data-qty", String(entry.delta));
          button.setAttribute("data-key", String(item.key));
          controls.appendChild(button);
          if (entry.delta === -1) {
            var qty = document.createElement("span");
            qty.className = "wf-pos-qty-value";
            qty.textContent = String(item.quantity);
            controls.appendChild(qty);
          }
        });

        var lineTotal = document.createElement("span");
        lineTotal.className = "wf-pos-cart-line";
        lineTotal.textContent = php(item.price * item.quantity);

        var remove = document.createElement("button");
        remove.type = "button";
        remove.className = "wf-pos-remove";
        remove.textContent = "Remove";
        remove.setAttribute("data-remove", String(item.key));

        row.appendChild(info);
        row.appendChild(controls);
        row.appendChild(lineTotal);
        row.appendChild(remove);
        rowsHost.appendChild(row);
      });

      var summary = totals();
      subtotalOut.textContent = php(summary.subtotal);
      vatOut.textContent = php(summary.vat);
      if (totalOut) totalOut.textContent = php(summary.total);
      var count = items.reduce(function (sum, item) {
        return sum + item.quantity;
      }, 0);
      if (countBadge) {
        countBadge.textContent = count + (count === 1 ? " item in cart" : " items in cart");
      }

      hiddenInput.value = JSON.stringify(
        items.map(function (item) {
          return {
            menuItemId: item.id,
            quantity: item.quantity,
            notes: item.notes || null,
          };
        })
      );
      submitButton.disabled = items.length === 0;
    }

    document.querySelectorAll("[data-add-item]").forEach(function (button) {
      button.addEventListener("click", function () {
        var id = Number(button.getAttribute("data-id"));
        var existing = items.find(function (item) {
          return item.id === id;
        });
        if (existing && existing.quantity < 99) {
          existing.quantity += 1;
        } else if (!existing) {
          items.push({
            key: nextKey++,
            id: id,
            name: button.getAttribute("data-name") || "Menu item",
            price: Number(button.getAttribute("data-price")) || 0,
            taxable: button.getAttribute("data-taxable") === "1",
            quantity: 1,
          });
        }
        render();
      });
    });

    rowsHost.addEventListener("click", function (event) {
      var target = event.target;
      if (target.hasAttribute("data-remove")) {
        var removeKey = Number(target.getAttribute("data-remove"));
        items = items.filter(function (item) {
          return item.key !== removeKey;
        });
        render();
        return;
      }
      if (target.hasAttribute("data-qty")) {
        var key = Number(target.getAttribute("data-key"));
        var delta = Number(target.getAttribute("data-qty"));
        var item = items.find(function (entry) {
          return entry.key === key;
        });
        if (!item) return;
        item.quantity = Math.max(0, Math.min(99, item.quantity + delta));
        if (item.quantity === 0) {
          items = items.filter(function (entry) {
            return entry.key !== key;
          });
        }
        render();
      }
    });

    var clearButton = cartForm.querySelector("[data-clear-cart]");
    if (clearButton) {
      clearButton.addEventListener("click", function () {
        items = [];
        render();
      });
    }

    var search = document.querySelector("[data-menu-search]");
    if (search) {
      search.addEventListener("input", function () {
        var term = search.value.trim().toLowerCase();
        document.querySelectorAll("[data-menu-group]").forEach(function (group) {
          var visible = 0;
          group.querySelectorAll("[data-add-item]").forEach(function (button) {
            var haystack = (button.getAttribute("data-search") || "").toLowerCase();
            var match = !term || haystack.indexOf(term) !== -1;
            button.hidden = !match;
            if (match) visible += 1;
          });
          group.hidden = visible === 0;
        });
      });
    }

    var reservation = cartForm.querySelector("[data-reservation]");
    if (reservation) {
      reservation.addEventListener("change", function () {
        var option = reservation.options[reservation.selectedIndex];
        if (!option || !option.value) return;
        var type = cartForm.querySelector("[data-order-type]");
        var table = cartForm.querySelector("[data-table]");
        var guest = cartForm.querySelector("[data-guest-label]");
        if (type) type.value = "dine_in";
        var tableId = option.getAttribute("data-table");
        if (table && tableId) table.value = tableId;
        if (guest && !guest.value) guest.value = option.getAttribute("data-guest") || "";
      });
    }

    render();
  }

  /* ── Payment panel ────────────────────────────────────────────────────── */
  var paymentForm = document.querySelector("[data-payment-form]");
  if (paymentForm) {
    var method = paymentForm.querySelector("[data-payment-method]");
    var cashField = paymentForm.querySelector("[data-cash-field]");
    var referenceField = paymentForm.querySelector("[data-reference-field]");
    var tendered = paymentForm.querySelector("[data-tendered]");
    var amountField = paymentForm.querySelector("#payment-amount");
    var preview = paymentForm.querySelector("[data-change-preview]");

    function syncMethod() {
      var cash = !method || method.value === "cash";
      if (cashField) cashField.hidden = !cash;
      if (referenceField) referenceField.hidden = cash;
      if (tendered) tendered.required = cash;
      var referenceInput = paymentForm.querySelector("#payment-reference");
      if (referenceInput) referenceInput.required = !cash;
    }

    function syncChange() {
      if (!preview) return;
      var paid = Number(amountField && amountField.value) || 0;
      var cash = Number(tendered && tendered.value) || 0;
      preview.textContent = "Change preview: " + php(Math.max(0, cash - paid));
    }

    if (method) method.addEventListener("change", syncMethod);
    if (tendered) tendered.addEventListener("input", syncChange);
    if (amountField) amountField.addEventListener("input", syncChange);

    paymentForm.querySelectorAll("[data-fill-cash]").forEach(function (button) {
      button.addEventListener("click", function () {
        var value = Number(button.getAttribute("data-fill-cash")) || 0;
        if (tendered) tendered.value = value.toFixed(2);
        if (amountField && Number(amountField.value) > value) {
          amountField.value = value.toFixed(2);
        }
        syncChange();
      });
    });

    syncMethod();
    syncChange();
  }
})();
