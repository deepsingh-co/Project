/* Customer and vendor demo authentication.
   Credentials are not verified by a server; a valid-looking email signs the
   visitor in and the session is remembered in localStorage for the flow. */

function switchTab(tab) {
  const loginForm = document.getElementById("login-form");
  const signupForm = document.getElementById("signup-form");
  const tabs = document.querySelectorAll(".tab");
  const isLogin = tab === "login";

  loginForm.classList.toggle("active-form", isLogin);
  signupForm.classList.toggle("active-form", !isLogin);
  tabs[0].classList.toggle("active", isLogin);
  tabs[1].classList.toggle("active", !isLogin);
  tabs[0].setAttribute("aria-selected", String(isLogin));
  tabs[1].setAttribute("aria-selected", String(!isLogin));

  const status = document.querySelector(".form-status");
  if (status) status.textContent = "";
  (isLogin ? loginForm : signupForm).querySelector("input")?.focus();
}

(function setupAuth() {
  const role = document.body.dataset.role === "vendor" ? "vendor" : "customer";
  const destination =
    role === "vendor" ? "dashboard.html" : "scrap-selection.html";
  const sessionKey = "scrapuncle.user";
  const loginForm = document.getElementById("login-form");
  const signupForm = document.getElementById("signup-form");
  const status = document.querySelector(".form-status");

  if (!loginForm || !signupForm) return;

  const announce = (message, state) => {
    if (!status) return;
    status.textContent = message;
    status.dataset.state = state || "";
  };

  const isEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

  const saveSession = (email) => {
    const session = {
      role,
      email,
      signedInAt: new Date().toISOString(),
    };
    try {
      localStorage.setItem(sessionKey, JSON.stringify(session));
    } catch (error) {
      /* Storage can be unavailable in private contexts. */
    }
    return session;
  };

  const signIn = (form, email) => {
    saveSession(email);
    announce(
      `${role === "vendor" ? "Vendor" : "Customer"} signed in. Opening your dashboard…`,
      "success"
    );
    const button = form.querySelector(".submit-btn");
    if (button) {
      button.disabled = true;
      button.textContent = "Signing in…";
    }
    window.setTimeout(() => {
      window.location.href = destination;
    }, 350);
  };

  // Prefill a remembered email without forcing a redirect.
  try {
    const saved = JSON.parse(localStorage.getItem(sessionKey) || "null");
    if (saved && saved.email && saved.role === role) {
      loginForm.querySelector('input[name="email"]').value = saved.email;
    }
  } catch (error) {
    /* Ignore malformed storage. */
  }

  loginForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const email = loginForm.querySelector('input[name="email"]').value.trim();
    const password = loginForm.querySelector('input[name="password"]').value;

    if (!isEmail(email)) {
      announce("Enter a valid email address.", "error");
      loginForm.querySelector('input[name="email"]').focus();
      return;
    }
    if (!password) {
      announce("Enter your password to continue.", "error");
      loginForm.querySelector('input[name="password"]').focus();
      return;
    }

    signIn(loginForm, email);
  });

  signupForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const email = signupForm.querySelector('input[name="email"]').value.trim();
    const password = signupForm.querySelector('input[name="password"]').value;
    const confirm = signupForm.querySelector('input[name="confirm"]').value;

    if (!isEmail(email)) {
      announce("Enter a valid email address.", "error");
      signupForm.querySelector('input[name="email"]').focus();
      return;
    }
    if (password.length < 6) {
      announce("Choose a password with at least 6 characters.", "error");
      signupForm.querySelector('input[name="password"]').focus();
      return;
    }
    if (password !== confirm) {
      announce("Passwords do not match. Try again.", "error");
      signupForm.querySelector('input[name="confirm"]').focus();
      return;
    }

    signIn(signupForm, email);
  });
})();
