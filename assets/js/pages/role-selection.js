function selectRole(role) {
  if (role === "customer") {
    window.location.href = "customer/auth.html";
  } else if (role === "vendor") {
    window.location.href = "vendor/auth.html";
  }
}

function handleRoleKey(event, role) {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    selectRole(role);
  }
}
