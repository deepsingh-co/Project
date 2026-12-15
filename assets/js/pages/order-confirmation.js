/* Order confirmation — renders the placed order, falling back to the flat
   pickup keys so older saved visits still display correctly. */

function readJSON(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "null");
    return value ?? fallback;
  } catch (error) {
    return fallback;
  }
}

function formatDate(value) {
  if (!value) return "Not selected";
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

function setText(id, value) {
  const node = document.getElementById(id);
  if (node) node.textContent = value;
}

document.addEventListener("DOMContentLoaded", () => {
  const order = readJSON("scrapuncle.lastOrder", null);
  const pickupDate = order?.date || localStorage.getItem("pickupDate");
  const pickupTime = order?.time || localStorage.getItem("pickupTime");
  const pickupNote =
    order?.address || localStorage.getItem("pickupAddress") || localStorage.getItem("pickupNote");
  const amount = order?.amount ?? Number(localStorage.getItem("scrapAmount") || 0);

  setText("orderIdDisplay", order?.id || "—");
  setText("pickupDateDisplay", formatDate(pickupDate));
  setText("pickupTimeDisplay", pickupTime || "Not selected");
  setText("pickupNoteDisplay", pickupNote || "Not provided");
  setText("scrapAmountDisplay", Number(amount || 0).toFixed(2));
});
