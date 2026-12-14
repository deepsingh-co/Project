function selectRole(role) {
  if (role === "customer") {
    window.location.href = "customer/auth.html";
  } else if (role === "vendor") {
    window.location.href = "vendor/auth.html";
  }
}
