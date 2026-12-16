/* Customer and vendor authentication backed by the Scrap Uncle server.
   Sessions live in HttpOnly cookies; the browser never stores credentials. */

function switchTab(tab) {
  const loginForm = document.getElementById("login-form");
  const signupForm = document.getElementById("signup-form");
  const tabs = document.querySelectorAll("[data-auth-tab]");
  const isLogin = tab === "login";
  if (!loginForm || !signupForm) return;

  loginForm.classList.toggle("active-form", isLogin);
  signupForm.classList.toggle("active-form", !isLogin);
  loginForm.hidden = !isLogin;
  signupForm.hidden = isLogin;
  tabs.forEach((button) => {
    const active = button.dataset.authTab === tab;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
    button.tabIndex = active ? 0 : -1;
  });

  const status = document.querySelector(".form-status");
  if (status) {
    status.textContent = "";
    status.dataset.state = "";
  }
  (isLogin ? loginForm : signupForm).querySelector("input")?.focus();
}

window.switchTab = switchTab;

(function setupAuth() {
  const role = document.body.dataset.role === "vendor" ? "vendor" : "customer";
  const defaultDestination = role === "vendor" ? "dashboard.html" : "scrap-selection.html";
  const loginForm = document.getElementById("login-form");
  const signupForm = document.getElementById("signup-form");
  const status = document.querySelector(".form-status");
  if (!loginForm || !signupForm) return;

  const next = window.SU.safeNext(role);
  const destination = next || defaultDestination;

  const announce = (message, state) => {
    if (!status) return;
    status.textContent = message;
    status.dataset.state = state || "";
  };

  const isEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value);

  const passwordProblem = (password) => {
    if (password.length < 8) return "Choose a password with at least 8 characters.";
    if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
      return "Include at least one letter and one number in your password.";
    }
    return "";
  };

  const setBusy = (form, busy, label) => {
    const button = form.querySelector(".submit-btn");
    if (!button) return;
    if (busy) {
      button.dataset.original = button.innerHTML;
      button.disabled = true;
      button.innerHTML = `<span class="btn-spinner" aria-hidden="true"></span>${label}`;
    } else {
      button.disabled = false;
      if (button.dataset.original) button.innerHTML = button.dataset.original;
    }
  };

  const finish = (message) => {
    announce(message, "success");
    window.setTimeout(() => {
      window.location.href = destination;
    }, 420);
  };

  const describeError = (error) => {
    if (error?.status === 429) {
      const wait = error.retryAfter ? ` Try again in about ${error.retryAfter} seconds.` : " Please wait a moment and try again.";
      return `${error.message}${wait}`;
    }
    return error?.message || "Something went wrong. Please try again.";
  };

  /* Tab wiring (no inline handlers, so the strict CSP stays intact). */
  document.querySelectorAll("[data-auth-tab]").forEach((button) => {
    button.addEventListener("click", () => switchTab(button.dataset.authTab));
    button.addEventListener("keydown", (event) => {
      if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
        event.preventDefault();
        const target = button.dataset.authTab === "login" ? "signup" : "login";
        switchTab(target);
        document.querySelector(`[data-auth-tab="${target}"]`)?.focus();
      }
    });
  });

  /* If this role is already signed in, skip the form. */
  window.SU.getMe(true)
    .then((user) => {
      if (user && user.role === role) {
        announce(`You're already signed in as ${user.name}. Opening your workspace…`, "success");
        window.setTimeout(() => window.location.replace(destination), 300);
      } else if (user && user.role !== role) {
        announce(`You're signed in as a ${user.role}. Signing in here will switch to your ${role} account.`, "");
      }
    })
    .catch(() => {});

  /* Demo credentials from the server (only available outside production). */
  window.SU.getConfig()
    .then((config) => {
      if (!config?.demoAccountsEnabled || !config.demoAccounts) return;
      const demo = config.demoAccounts[role];
      const hint = document.getElementById("demoHint");
      if (!demo || !hint) return;
      hint.hidden = false;
      hint.replaceChildren();
      const text = document.createElement("span");
      text.textContent = `Demo ${role}: ${demo.email} / ${demo.password}`;
      const fill = document.createElement("button");
      fill.type = "button";
      fill.className = "demo-fill";
      fill.textContent = "Fill demo login";
      fill.addEventListener("click", () => {
        switchTab("login");
        loginForm.querySelector('input[name="email"]').value = demo.email;
        loginForm.querySelector('input[name="password"]').value = demo.password;
        loginForm.querySelector('input[name="password"]').focus();
      });
      hint.append(text, fill);
    })
    .catch(() => {});

  /* Remember the last email used on this device (never the password). */
  try {
    const savedEmail = localStorage.getItem("scrapuncle.lastEmail");
    if (savedEmail) loginForm.querySelector('input[name="email"]').value = savedEmail;
  } catch (error) {
    /* Storage is optional. */
  }

  loginForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const emailField = loginForm.querySelector('input[name="email"]');
    const passwordField = loginForm.querySelector('input[name="password"]');
    const email = emailField.value.trim().toLowerCase();
    const password = passwordField.value;

    if (!isEmail(email)) {
      announce("Enter a valid email address.", "error");
      emailField.focus();
      return;
    }
    if (!password) {
      announce("Enter your password to continue.", "error");
      passwordField.focus();
      return;
    }

    setBusy(loginForm, true, "Signing in…");
    announce("Checking your credentials…", "");
    try {
      const payload = await window.SU.api("/auth/login", {
        method: "POST",
        body: { email, password, role },
      });
      try {
        localStorage.setItem("scrapuncle.lastEmail", email);
      } catch (error) {
        /* ignore */
      }
      finish(`${payload.user?.name ? `Welcome back, ${payload.user.name}` : "Signed in"}. Opening your workspace…`);
    } catch (error) {
      setBusy(loginForm, false);
      announce(describeError(error), "error");
      if (error?.status === 401) {
        passwordField.value = "";
        passwordField.focus();
      }
    }
  });

  signupForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const nameField = signupForm.querySelector('input[name="name"]');
    const emailField = signupForm.querySelector('input[name="email"]');
    const passwordField = signupForm.querySelector('input[name="password"]');
    const confirmField = signupForm.querySelector('input[name="confirm"]');
    const name = nameField ? nameField.value.trim() : "";
    const email = emailField.value.trim().toLowerCase();
    const password = passwordField.value;
    const confirm = confirmField.value;

    if (name && name.length < 2) {
      announce("Enter your full name (at least 2 characters).", "error");
      nameField.focus();
      return;
    }
    if (!isEmail(email)) {
      announce("Enter a valid email address.", "error");
      emailField.focus();
      return;
    }
    const problem = passwordProblem(password);
    if (problem) {
      announce(problem, "error");
      passwordField.focus();
      return;
    }
    if (password !== confirm) {
      announce("Passwords do not match. Try again.", "error");
      confirmField.focus();
      return;
    }

    setBusy(signupForm, true, "Creating account…");
    announce("Creating your secure account…", "");
    try {
      await window.SU.api("/auth/signup", {
        method: "POST",
        body: { role, email, password, ...(name ? { name } : {}) },
      });
      try {
        localStorage.setItem("scrapuncle.lastEmail", email);
      } catch (error) {
        /* ignore */
      }
      finish("Account created. Opening your workspace…");
    } catch (error) {
      setBusy(signupForm, false);
      announce(describeError(error), "error");
    }
  });
})();
