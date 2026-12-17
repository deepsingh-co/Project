/* Vendor payment desk — settles the payout for an arrived pickup.
   - Razorpay mode: the server creates the order, checkout collects the
     payment details, and the server verifies the signature before closing
     the order. No card data ever touches Scrap Uncle.
   - Demo mode (no keys configured): payments are recorded server-side and
     clearly labelled as demo. Cash is always available as a real method. */

(() => {
  "use strict";

  const state = {
    order: null,
    config: null,
    razorpayEnabled: false,
    activeTab: "UPI",
    busy: false,
  };

  const $ = (id) => document.getElementById(id);

  function setStatus(message, kind) {
    const node = $("payStatus");
    if (!node) return;
    node.textContent = message || "";
    node.dataset.state = kind || "";
  }

  function setBusy(busy) {
    state.busy = busy;
    document.querySelectorAll("[data-pay-method], [data-pay-cash]").forEach((button) => {
      button.disabled = busy || !canPay();
    });
  }

  function canPay() {
    return Boolean(
      state.order &&
        state.order.status === "arrived" &&
        state.order.handoverVerified &&
        !isPaid(state.order)
    );
  }

  function isPaid(order) {
    return ["paid", "paid-demo", "paid-cash"].includes(order?.paymentStatus);
  }

  function showNotice(html) {
    const notice = $("payNotice");
    if (!notice) return;
    notice.hidden = !html;
    notice.innerHTML = html || "";
  }

  function openTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll("[data-pay-tab]").forEach((tab) => {
      const active = tab.dataset.payTab === tabName;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
    });
    document.querySelectorAll(".tab-content").forEach((content) => {
      content.classList.toggle("active", content.id === tabName.toLowerCase());
    });
    setStatus("");
  }

  function applyModeCopy() {
    const enabled = Boolean(state.config?.razorpayEnabled);
    const isDemo = !enabled;

    const modeTitle = $("payModeTitle");
    const modeText = $("payModeText");
    if (modeTitle) modeTitle.textContent = enabled ? "Secure Razorpay checkout" : "Demo checkout";
    if (modeText) {
      modeText.textContent = enabled
        ? "Payments are processed by Razorpay. Card and UPI details are entered on their PCI-DSS compliant checkout and verified on our server with a signature check."
        : "No Razorpay key is configured on this server, so payments are recorded as clearly labelled demo entries. No real money moves. Add Razorpay keys to enable live checkout.";
    }

    document.querySelectorAll("[data-pay-method]").forEach((button) => {
      const label = button.querySelector(".btn-label");
      if (!label) return;
      const method = button.dataset.payMethod;
      label.textContent = isDemo ? `Record demo ${method} payment` : "Continue to secure checkout";
    });
  }

  function render() {
    const order = state.order;
    if (!order) return;

    const amount = Number(order.finalAmount ?? order.amount ?? 0);
    const amountDisplay = $("amountDisplay");
    if (amountDisplay) amountDisplay.textContent = window.SU.money(amount);

    const note = $("amountNote");
    if (note) {
      const customer = order.customerName || "Customer";
      note.textContent = `Order ${order.id} · ${customer}${order.customerPhone ? ` · ${order.customerPhone}` : ""}`;
    }

    const flow = $("payFlow");
    const receipt = $("payReceipt");

    if (isPaid(order)) {
      if (flow) flow.hidden = true;
      if (receipt) receipt.hidden = false;
      showNotice("");
      const setText = (id, value) => {
        const node = $(id);
        if (node) node.textContent = value;
      };
      setText("receiptOrder", order.id);
      setText("receiptAmount", window.SU.money(order.finalAmount ?? order.amount));
      setText("receiptMethod", order.paymentMethod || window.SU.paymentMeta(order.paymentStatus).label);
      setText("receiptId", order.paymentId || "—");
      setText("receiptTime", window.SU.formatDateTime(order.completedAt || order.updatedAt));
      setStatus("Payment recorded. The customer has been notified and the order is complete.", "success");
      return;
    }

    if (flow) flow.hidden = false;
    if (receipt) receipt.hidden = true;

    if (order.status !== "arrived") {
      const label =
        order.status === "completed"
          ? "This order is already closed."
          : "This pickup hasn't been marked as arrived yet.";
      showNotice(
        `${window.SU.escapeHtml(label)} <a href="dashboard.html?order=${encodeURIComponent(order.id)}">Return to the dashboard</a> and mark it as arrived at the doorstep before collecting payment.`
      );
      setBusy(false);
      return;
    }

    if (!order.handoverVerified) {
      showNotice(
        `<strong>Payment is locked.</strong> Ask the customer for their 6-digit handover OTP and verify it on your <a href="dashboard.html?order=${encodeURIComponent(order.id)}#orders">vendor dashboard</a> to unlock the payment desk.`
      );
      setStatus("Verify the customer's handover OTP before collecting payment.");
      setBusy(false);
      return;
    }

    showNotice("");
    applyModeCopy();
    setBusy(false);
  }

  async function loadOrder(orderId) {
    const payload = await window.SU.api(`/orders/${encodeURIComponent(orderId)}`);
    state.order = payload.order;
    return state.order;
  }

  async function findOrderId() {
    const params = new URLSearchParams(location.search);
    if (params.get("order")) return params.get("order");
    try {
      const saved = sessionStorage.getItem("su.focusOrder");
      if (saved) return saved;
    } catch (error) {
      /* ignore */
    }
    const payload = await window.SU.api("/vendor/orders");
    const active = payload.activeOrders || [];
    const arrivedReady = active.find(
      (order) => order.status === "arrived" && order.handoverVerified && !isPaid(order)
    );
    if (arrivedReady) return arrivedReady.id;
    const arrived = active.find((order) => order.status === "arrived" && !isPaid(order));
    if (arrived) return arrived.id;
    const arrivedAny = active.find((order) => order.status === "arrived");
    return arrivedAny?.id || "";
  }

  async function recordDemo(method) {
    setStatus("Recording demo payment…");
    const payload = await window.SU.api(`/orders/${encodeURIComponent(state.order.id)}/payment/demo`, {
      method: "POST",
      body: { method },
    });
    state.order = payload.order;
    render();
    window.SU.toast("Demo payment recorded and the order is complete.", "success");
  }

  async function verifyRazorpayPayment(response) {
    setStatus("Verifying payment with the server…");
    try {
      const payload = await window.SU.api(`/orders/${encodeURIComponent(state.order.id)}/payment/verify`, {
        method: "POST",
        body: {
          razorpay_order_id: response.razorpay_order_id,
          razorpay_payment_id: response.razorpay_payment_id,
          razorpay_signature: response.razorpay_signature,
        },
      });
      state.order = payload.order;
      setBusy(false);
      render();
      window.SU.toast("Payment successful. Receipt saved against the order.", "success");
    } catch (error) {
      setBusy(false);
      setStatus(error?.message || "Payment could not be verified. If money left your account, it will be reconciled automatically.", "error");
    }
  }

  async function startRazorpay() {
    const orderId = state.order.id;
    const payload = await window.SU.api(`/orders/${encodeURIComponent(orderId)}/payment/order`, { method: "POST" });

    if (payload.mode === "demo") {
      await recordDemo(state.activeTab);
      return;
    }

    if (typeof window.Razorpay !== "function") {
      throw new Error("Razorpay checkout could not load. Check your connection and try again.");
    }

    const user = await window.SU.getMe();
    const checkout = new window.Razorpay({
      key: payload.keyId,
      amount: Math.round(Number(payload.amount) * 100),
      currency: payload.currency || "INR",
      order_id: payload.razorpayOrderId,
      name: "Scrap Uncle",
      description: `Pickup payout · ${orderId}`,
      notes: { orderId },
      prefill: {
        name: user?.name || "",
        email: user?.email || "",
        contact: user?.phone || "",
      },
      theme: { color: "#1fc45f" },
      handler(response) {
        verifyRazorpayPayment(response);
      },
      modal: {
        ondismiss() {
          if (state.busy) {
            setBusy(false);
            setStatus("Checkout closed before payment was completed. You can try again anytime.");
          }
        },
      },
    });

    checkout.on("payment.failed", (response) => {
      setBusy(false);
      setStatus(
        `Payment failed: ${response?.error?.description || "the bank declined the transaction."} You can retry.`,
        "error"
      );
    });

    checkout.open();
  }

  async function handleMethod(method) {
    if (state.busy || !canPay()) return;
    setBusy(true);
    setStatus("Starting secure payment…");
    try {
      await startRazorpay();
      if (state.order && isPaid(state.order)) setBusy(false);
      else if (state.busy) setStatus("Complete the payment in the secure checkout window.");
    } catch (error) {
      if (error?.status === 401) {
        window.location.replace(window.SU.authUrl("vendor", window.SU.currentFile()));
        return;
      }
      setBusy(false);
      setStatus(error?.message || "Could not start the payment. Please try again.", "error");
    }
  }

  async function handleCash() {
    if (state.busy || !canPay()) return;
    setBusy(true);
    setStatus("Recording cash payment…");
    try {
      const payload = await window.SU.api(`/orders/${encodeURIComponent(state.order.id)}/payment/cash`, { method: "POST" });
      state.order = payload.order;
      setBusy(false);
      render();
      window.SU.toast("Cash payment recorded. The order is complete.", "success");
    } catch (error) {
      setBusy(false);
      setStatus(error?.message || "Could not record the cash payment.", "error");
    }
  }

  document.addEventListener("DOMContentLoaded", async () => {
    try {
      await window.SU.requireAuth("vendor");
    } catch (error) {
      if (error?.status === 0) setStatus(error.message, "error");
      return;
    }

    document.querySelectorAll("[data-pay-tab]").forEach((tab) => {
      tab.addEventListener("click", () => openTab(tab.dataset.payTab));
      tab.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
        event.preventDefault();
        const order = ["UPI", "Card", "Wallet", "Cash"];
        const index = order.indexOf(tab.dataset.payTab);
        const next = order[(index + (event.key === "ArrowRight" ? 1 : order.length - 1)) % order.length];
        openTab(next);
        document.querySelector(`[data-pay-tab="${next}"]`)?.focus();
      });
    });

    document.querySelectorAll("[data-pay-method]").forEach((button) => {
      button.addEventListener("click", () => handleMethod(button.dataset.payMethod));
    });
    document.querySelector("[data-pay-cash]")?.addEventListener("click", handleCash);

    window.SU.getConfig()
      .then((config) => {
        state.config = config;
        applyModeCopy();
      })
      .catch(() => {
        applyModeCopy();
      });

    try {
      const orderId = await findOrderId();
      if (!orderId) {
        $("amountNote").textContent = "No pickup is ready for settlement yet.";
        showNotice(
          'Mark a pickup as arrived from the <a href="dashboard.html">dashboard</a> to collect payment here.'
        );
        return;
      }
      await loadOrder(orderId);
      render();
    } catch (error) {
      if (error?.status === 401) {
        window.location.replace(window.SU.authUrl("vendor", window.SU.currentFile()));
        return;
      }
      $("amountNote").textContent = "Order could not be loaded.";
      showNotice(
        `${window.SU.escapeHtml(error?.message || "We couldn't find that order.")} <a href="dashboard.html">Back to dashboard</a>`
      );
      return;
    }

    window.SU.onEvent((event) => {
      if (event.type === "order:update" && event.order?.id === state.order?.id) {
        state.order = event.order;
        render();
      }
    });
  });
})();
