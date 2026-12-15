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

function renderCart() {
  const list = document.getElementById("cartItems");
  if (!list) return;

  list.replaceChildren();
  const items = readCart();

  if (!items.length) {
    const empty = document.createElement("li");
    empty.className = "cart-empty";
    empty.textContent = "No scrap added yet. Start with a material above.";
    list.append(empty);
    return;
  }

  items.forEach((item) => {
    const row = document.createElement("li");
    row.className = "cart-item";

    const copy = document.createElement("span");
    copy.className = "cart-item-copy";
    const name = document.createElement("strong");
    name.textContent = item.name;
    const meta = document.createElement("small");
    meta.textContent = `${item.weight} kg × ₹${Number(item.rate).toFixed(2)}/kg`;
    copy.append(name, meta);

    const cost = document.createElement("span");
    cost.className = "cart-item-cost";
    cost.textContent = `₹${Number(item.cost).toFixed(2)}`;

    row.append(copy, cost);
    list.append(row);
  });
}

function addItem(item) {
  const items = readCart();
  items.push(item);
  writeCart(items);
  itemTotal += item.cost;
  updateTotals();
  renderCart();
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
  button.textContent = "Added";
  button.disabled = true;
  button.classList.add("is-added");

  window.setTimeout(() => {
    button.textContent = "Add";
    button.disabled = false;
    button.classList.remove("is-added");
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
  const serviceNode = document.getElementById("serviceCharge");
  const grandNode = document.getElementById("grandTotal");
  const service = itemTotal > 0 ? SERVICE_CHARGE : 0;
  const grandTotal = itemTotal + service;

  if (itemNode) itemNode.textContent = itemTotal.toFixed(2);
  if (serviceNode) serviceNode.textContent = service.toFixed(2);
  if (grandNode) grandNode.textContent = grandTotal.toFixed(2);

  try {
    localStorage.setItem("scrapAmount", grandTotal.toFixed(2));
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
  renderCart();
  if (items.length) {
    setStatus(`Cart restored — ${items.length} item${items.length === 1 ? "" : "s"} saved.`, "success");
  }
});
