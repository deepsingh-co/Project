/* Role selection — routes customers and vendors to their own sign-in. */

(function setupRoleSelection() {
  "use strict";

  const selectRole = (role) => {
    if (role === "customer") window.location.href = "customer/auth.html";
    else if (role === "vendor") window.location.href = "vendor/auth.html";
  };

  document.querySelectorAll("[data-role]").forEach((card) => {
    const role = card.dataset.role;
    card.addEventListener("click", () => selectRole(role));
    card.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        selectRole(role);
      }
    });
  });
})();
