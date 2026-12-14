function selectRole(role) {
  if (role === "customer") {
    window.location.href = "pages/customer/auth.html";
  } else if (role === "vendor") {
    window.location.href = "pages/vendor/auth.html";
  }
}
