/* Scrap selection — builds the customer's cart and carries the total into
   scheduling. The cart is kept in localStorage so a reload does not lose it. */

const SERVICE_CHARGE = 10;
const CART_KEY = "scrapuncle.cart";
let itemTotal = 0;

function readCart() {
  try {
    const parsed = JSON.parse(localStorage.getItem(CART_KEY) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    return [];
  }
}

function writeCart(items) {
  try {
    localStorage.setItem(CART_KEY, JSON.stringify(items));
  } catch (error) {
    /* Storage is optional; totals still work for this visit. */
  }
}

function setStatus(message, state) {
  const status = document.getElementById("cartStatus");
  if (!status) return;
  status.textContent = message;
  status.dataset.state = state || "";
}

function addItem(item) {
  const items = readCart();
  items.push(item);
  writeCart(items);
  itemTotal += item.cost;
  updateTotals();
  setStatus(`${item.name} added — ${item.weight} kg for ₹${item.cost.toFixed(2)}.`, "success");
}

function addToCart(button) {
  const card = button.closest(".scrap-card");
  const input = card.querySelector("input");
  const weight = parseFloat(input.value);
  const rate = parseFloat(card.dataset.price);
  const name = card.querySelector("h3").textContent.trim();

  if (!weight || weight <= 0) {
    setStatus("Enter a weight greater than zero before adding.", "error");
    input.focus();
    return;
  }

  const cost = weight * rate;
  addItem({ name, weight, rate, cost });

  input.value = "";
  button.textContent = "Added ✓";
  button.disabled = true;
  button.style.backgroundColor = "#9ca3af";

  window.setTimeout(() => {
    button.textContent = "Add";
    button.disabled = false;
    button.style.backgroundColor = "";
  }, 2200);
}

function addCustomScrap() {
  const nameField = document.getElementById("customName");
  const priceField = document.getElementById("customPrice");
  const weightField = document.getElementById("customWeight");
  const name = nameField.value.trim();
  const weight = parseFloat(weightField.value);
  const rate = parseFloat(priceField.value);

  if (!name || !weight || weight <= 0 || !rate || rate <= 0) {
    setStatus("Fill in a name, price per kg, and weight for custom scrap.", "error");
    (name ? (weight ? priceField : weightField) : nameField).focus();
    return;
  }

  addItem({ name, weight, rate, cost: weight * rate });

  nameField.value = "";
  weightField.value = "";
  priceField.value = "";
  nameField.focus();
}

function updateTotals() {
  const itemNode = document.getElementById("itemTotal");
  const grandNode = document.getElementById("grandTotal");
  if (itemNode) itemNode.textContent = itemTotal.toFixed(2);
  if (grandNode) grandNode.textContent = (itemTotal + SERVICE_CHARGE).toFixed(2);

  try {
    localStorage.setItem("scrapAmount", (itemTotal + SERVICE_CHARGE).toFixed(2));
  } catch (error) {
    /* Storage is optional. */
  }
}

function proceed() {
  if (itemTotal <= 0) {
    setStatus("Add at least one scrap item before choosing a time slot.", "error");
    document.querySelector(".scrap-card input")?.focus();
    return;
  }

  updateTotals();
  window.location.href = "schedule-pickup.html";
}

document.addEventListener("DOMContentLoaded", () => {
  const items = readCart();
  itemTotal = items.reduce((sum, item) => sum + (Number(item.cost) || 0), 0);
  updateTotals();
  if (items.length) {
    setStatus(`Cart restored — ${items.length} item${items.length === 1 ? "" : "s"} saved.`, "success");
  }
});
