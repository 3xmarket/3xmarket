const form = document.querySelector("#product-form");
const editorPanel = document.querySelector("#product-editor-panel");
const newProductButton = document.querySelector("#new-product");
const productList = document.querySelector("#product-list");
const productSearch = document.querySelector("#product-search");
const formStatus = document.querySelector("#form-status");
const listStatus = document.querySelector("#list-status");
const analyticsStatus = document.querySelector("#analytics-status");
const paymentReviewStatus = document.querySelector("#payment-review-status");
const paymentReviewList = document.querySelector("#payment-review-list");
const monthInput = document.querySelector("#metrics-month");
const imageInput = document.querySelector("#product-image");
const imagePreview = document.querySelector("#image-preview");
const detailList = document.querySelector("#product-details");
const stockEditor = document.querySelector("#stock-editor");
const stockInput = document.querySelector("#stock-input");
const stockCount = document.querySelector("#stock-count");
const stockUploadButton = document.querySelector("#upload-stock");
const stockStatus = document.querySelector("#stock-status");
const tabButtons = [...document.querySelectorAll('[role="tab"]')];
const currentMonth = new Date().toISOString().slice(0, 7);
let products = [];
let currentProduct = null;
let currentImageKey = "";
let previewUrl = "";

const formatPrice = (price) => new Intl.NumberFormat("da-DK", {
  style: "currency",
  currency: "DKK"
}).format(price);

const formatCount = (value) => new Intl.NumberFormat("da-DK").format(value);

function showStatus(element, message, isError = false) {
  element.textContent = message;
  element.hidden = !message;
  element.classList.toggle("is-error", isError);
}

async function requestJson(url, options) {
  const response = await fetch(url, options);
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error(`Serveren returnerede et ugyldigt svar (HTTP ${response.status}).`);
  }
  if (!response.ok) {
    throw new Error(data.error || `Anmodningen mislykkedes (HTTP ${response.status}).`);
  }
  return data;
}

function activateTab(button, moveFocus = false) {
  tabButtons.forEach((tab) => {
    const active = tab === button;
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
    document.querySelector(`#${tab.getAttribute("aria-controls")}`).hidden = !active;
  });
  if (moveFocus) button.focus();
}

tabButtons.forEach((button, index) => {
  button.addEventListener("click", () => activateTab(button));
  button.addEventListener("keydown", (event) => {
    let nextIndex;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % tabButtons.length;
    else if (event.key === "ArrowLeft") nextIndex = (index - 1 + tabButtons.length) % tabButtons.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = tabButtons.length - 1;
    else return;

    event.preventDefault();
    activateTab(tabButtons[nextIndex], true);
  });
});

function clearPreviewUrl() {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = "";
}

function updateImagePreview(src) {
  imagePreview.src = src;
  imagePreview.hidden = !src;
}

function createDetailRow(detail = {}) {
  const row = document.createElement("div");
  row.className = "detail-row";

  const titleLabel = document.createElement("label");
  titleLabel.className = "detail-title-field";
  titleLabel.textContent = "Overskrift";
  const titleInput = document.createElement("input");
  titleInput.required = true;
  titleInput.maxLength = 120;
  titleInput.dataset.detailTitle = "";
  titleInput.value = detail.title || "";
  titleLabel.append(titleInput);

  const textLabel = document.createElement("label");
  textLabel.textContent = "Tekst";
  const textInput = document.createElement("textarea");
  textInput.required = true;
  textInput.maxLength = 1000;
  textInput.rows = 3;
  textInput.dataset.detailText = "";
  textInput.value = detail.text || "";
  textLabel.append(textInput);

  const linkFields = document.createElement("div");
  linkFields.className = "detail-link-fields";
  const linkTextLabel = document.createElement("label");
  linkTextLabel.textContent = "Linktekst (valgfri)";
  const linkTextInput = document.createElement("input");
  linkTextInput.maxLength = 200;
  linkTextInput.dataset.detailLinkText = "";
  linkTextInput.value = detail.linkText || "";
  linkTextLabel.append(linkTextInput);

  const linkHrefLabel = document.createElement("label");
  linkHrefLabel.textContent = "Linkadresse (valgfri)";
  const linkHrefInput = document.createElement("input");
  linkHrefInput.type = "text";
  linkHrefInput.maxLength = 2048;
  linkHrefInput.dataset.detailLinkHref = "";
  linkHrefInput.value = detail.linkHref || "";
  linkHrefLabel.append(linkHrefInput);
  linkFields.append(linkTextLabel, linkHrefLabel);

  const remove = document.createElement("button");
  remove.className = "text-button text-button-danger detail-remove";
  remove.type = "button";
  remove.textContent = "Fjern detalje";
  remove.addEventListener("click", () => row.remove());

  row.append(titleLabel, textLabel, linkFields, remove);
  detailList.append(row);
}

function collectDetails() {
  return [...detailList.querySelectorAll(".detail-row")].map((row) => {
    const detail = {
      title: row.querySelector("[data-detail-title]").value.trim(),
      text: row.querySelector("[data-detail-text]").value.trim()
    };
    const linkText = row.querySelector("[data-detail-link-text]").value.trim();
    const linkHref = row.querySelector("[data-detail-link-href]").value.trim();
    if (linkText) detail.linkText = linkText;
    if (linkHref) detail.linkHref = linkHref;
    return detail;
  });
}

function renderProducts() {
  const search = productSearch.value.trim().toLocaleLowerCase("da-DK");
  const filteredProducts = products.filter((product) => (
    `${product.name} ${product.slug} ${product.category}`.toLocaleLowerCase("da-DK").includes(search)
  ));
  const fragment = document.createDocumentFragment();

  filteredProducts.forEach((product) => {
    const card = document.createElement("article");
    card.className = `admin-product${product.active ? "" : " is-inactive"}`;
    const image = document.createElement(product.icon ? "img" : "span");
    image.className = "admin-product-image";
    if (product.icon) {
      image.src = product.icon;
      image.alt = "";
      image.loading = "lazy";
    } else {
      image.textContent = product.name.slice(0, 1).toUpperCase();
      image.setAttribute("aria-hidden", "true");
    }

    const summary = document.createElement("div");
    summary.className = "admin-product-summary";
    const name = document.createElement("h4");
    name.textContent = product.name;
    const price = document.createElement("p");
    price.className = "admin-product-price";
    price.textContent = formatPrice(product.price);
    if (product.compareAtPrice !== undefined) {
      const comparePrice = document.createElement("s");
      comparePrice.className = "admin-product-compare";
      comparePrice.textContent = formatPrice(product.compareAtPrice);
      price.append(comparePrice);
    }
    const state = document.createElement("span");
    state.className = "product-state";
    state.textContent = `${product.active ? "Synlig" : "Skjult"} · ${product.slug} · ${product.stockCount || 0} på lager`;
    summary.append(name, price, state);

    const actions = document.createElement("div");
    actions.className = "product-actions";
    const edit = document.createElement("button");
    edit.className = "button button-secondary";
    edit.type = "button";
    edit.textContent = "Redigér";
    edit.addEventListener("click", () => editProduct(product));

    const toggle = document.createElement("button");
    toggle.className = "text-button";
    toggle.type = "button";
    toggle.textContent = product.active ? "Skjul" : "Gendan";
    toggle.addEventListener("click", () => toggleProduct(product));

    const remove = document.createElement("button");
    remove.className = "text-button text-button-danger";
    remove.type = "button";
    remove.textContent = "Slet";
    remove.addEventListener("click", () => permanentlyDeleteProduct(product));
    actions.append(edit, toggle, remove);
    card.append(image, summary, actions);
    fragment.append(card);
  });

  productList.replaceChildren(fragment);
  if (!filteredProducts.length) {
    const empty = document.createElement("p");
    empty.className = "empty-product-list";
    empty.textContent = products.length
      ? "Ingen produkter matcher din søgning."
      : "Der er ingen produkter i kataloget endnu.";
    productList.append(empty);
  }
}

function openNewProduct() {
  form.reset();
  currentProduct = null;
  currentImageKey = "";
  detailList.replaceChildren();
  stockEditor.hidden = true;
  stockInput.value = "";
  stockCount.textContent = "0";
  showStatus(stockStatus, "");
  imageInput.value = "";
  clearPreviewUrl();
  updateImagePreview("");
  document.querySelector("#product-slug").readOnly = false;
  document.querySelector("#product-active").checked = true;
  document.querySelector("#editor-title").textContent = "Nyt produkt";
  newProductButton.textContent = "Upload produkt";
  showStatus(formStatus, "");
  editorPanel.hidden = false;
  form.scrollIntoView({ behavior: "smooth", block: "start" });
  document.querySelector("#product-slug").focus({ preventScroll: true });
}

function closeEditor() {
  form.reset();
  currentProduct = null;
  currentImageKey = "";
  detailList.replaceChildren();
  stockEditor.hidden = true;
  stockInput.value = "";
  showStatus(stockStatus, "");
  imageInput.value = "";
  clearPreviewUrl();
  updateImagePreview("");
  editorPanel.hidden = true;
  newProductButton.textContent = "Tilføj produkt";
  showStatus(formStatus, "");
}

function editProduct(product) {
  currentProduct = product;
  currentImageKey = product.imageKey || "";
  form.reset();
  detailList.replaceChildren();
  document.querySelector("#product-slug").value = product.slug;
  document.querySelector("#product-slug").readOnly = true;
  document.querySelector("#product-name").value = product.name;
  document.querySelector("#product-category").value = product.category;
  document.querySelector("#product-price").value = product.price.toFixed(2);
  document.querySelector("#product-compare-price").value = product.compareAtPrice?.toFixed(2) || "";
  document.querySelector("#product-description").value = product.description || "";
  document.querySelector("#product-active").checked = product.active;
  (product.details || []).forEach(createDetailRow);
  stockEditor.hidden = false;
  stockInput.value = "";
  stockCount.textContent = String(product.stockCount || 0);
  showStatus(stockStatus, "");
  imageInput.value = "";
  clearPreviewUrl();
  updateImagePreview(product.icon || "");
  document.querySelector("#editor-title").textContent = "Redigér produkt";
  newProductButton.textContent = "Gem ændringer";
  showStatus(formStatus, "");
  editorPanel.hidden = false;
  form.scrollIntoView({ behavior: "smooth", block: "start" });
}

async function loadProducts() {
  showStatus(listStatus, "Henter produkter …");
  try {
    products = await requestJson("/api/admin/products");
    renderProducts();
    showStatus(listStatus, "");
    return true;
  } catch (error) {
    console.error("Could not load admin products.", error);
    showStatus(listStatus, error.message, true);
    return false;
  }
}

function setMetric(valueId, noteId, metric, formatter, noteBuilder) {
  document.querySelector(`#${valueId}`).textContent = metric?.available
    ? formatter(metric)
    : "—";
  document.querySelector(`#${noteId}`).textContent = metric?.available
    ? noteBuilder(metric)
    : metric?.message || "Målingen er ikke tilgængelig.";
}

function renderMetrics(metrics) {
  const visitors = metrics.visitors;
  setMetric(
    "visitors-value",
    "visitors-note",
    visitors,
    (value) => formatCount(value.count),
    () => "Cloudflares zone-estimat for unikke IP-adresser; kan inkludere interne forespørgsler og er ikke unikke personer."
  );
  setMetric(
    "buyers-value",
    "buyers-note",
    metrics.sales,
    (value) => formatCount(value.buyers),
    () => "Unikke købere med verificerede betalte ordrer."
  );
  setMetric(
    "orders-value",
    "orders-note",
    metrics.sales,
    (value) => formatCount(value.orders),
    () => "Betalte ordrer i den valgte måned."
  );
  setMetric(
    "revenue-value",
    "revenue-note",
    metrics.sales,
    (value) => formatPrice(value.revenueMinor / 100),
    () => "Samlet værdi af verificerede betalte ordrer."
  );
  setMetric(
    "profit-value",
    "profit-note",
    metrics.sales,
    (value) => formatPrice(value.estimatedProfitMinor / 100),
    (value) => `${formatCount(value.itemsSold)} produkter × 18 kr. estimeret fortjeneste pr. produkt.`
  );

}

async function loadMetrics() {
  showStatus(analyticsStatus, "Henter månedlige butikstal …");
  try {
    const metrics = await requestJson(
      `/api/admin/metrics?month=${encodeURIComponent(monthInput.value)}`
    );
    renderMetrics(metrics);
    showStatus(analyticsStatus, "");
  } catch (error) {
    console.error("Could not load admin analytics.", error);
    showStatus(analyticsStatus, error.message, true);
  }
}

async function loadPaymentReviews() {
  showStatus(paymentReviewStatus, "Henter ordrer …");
  try {
    const result = await requestJson("/api/admin/orders");
    const fragment = document.createDocumentFragment();
    result.orders.forEach((order) => {
      const item = document.createElement("li");
      item.className = "payment-review-item";
      const id = document.createElement("strong");
      id.textContent = order.id;
      const amount = document.createElement("span");
      const paymentPrice = new Intl.NumberFormat("da-DK", {
        style: "currency",
        currency: order.paymentCurrency
      }).format(order.paymentTotalMinor / 100);
      amount.textContent = `${formatPrice(order.totalDkkMinor / 100)} · Betalt ${paymentPrice}`;
      const created = document.createElement("span");
      created.textContent = order.createdAt;
      item.append(id, amount, created);
      fragment.append(item);
    });
    paymentReviewList.replaceChildren(fragment);
    showStatus(
      paymentReviewStatus,
      result.orders.length ? `${result.orders.length} ordre(r) kræver manuel opfølgning.` : "Ingen betalte ordrer kræver manuel opfølgning."
    );
  } catch (error) {
    console.error("Could not load paid orders requiring review.", error);
    showStatus(paymentReviewStatus, error.message, true);
  }
}

async function uploadProductImage(file) {
  const body = new FormData();
  body.append("file", file);
  const response = await requestJson("/api/admin/images", {
    method: "POST",
    body
  });
  currentImageKey = response.imageKey;
  return currentImageKey;
}

function parseStockRows(value) {
  const lines = value.split(/\r?\n/).filter((line) => line.trim());
  if (!lines.length) throw new Error("Indsæt mindst ét login, før du uploader.");
  if (lines.length > 100) throw new Error("Upload højst 100 loginoplysninger ad gangen.");

  return lines.map((line) => {
    const separator = line.indexOf("\t");
    if (separator <= 0 || separator === line.length - 1) {
      throw new Error("Hver linje skal indeholde en mail og adgangskode adskilt af en tabulator.");
    }
    return {
      email: line.slice(0, separator).trim(),
      password: line.slice(separator + 1)
    };
  });
}

async function uploadProductStock() {
  if (!currentProduct) return;
  stockUploadButton.disabled = true;
  showStatus(stockStatus, "Krypterer og uploader lager …");
  try {
    const credentials = parseStockRows(stockInput.value);
    const result = await requestJson(
      `/api/admin/products/${encodeURIComponent(currentProduct.slug)}/stock`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ credentials })
      }
    );
    stockInput.value = "";
    currentProduct.stockCount = result.availableStock;
    stockCount.textContent = String(result.availableStock);
    if (await loadProducts()) {
      showStatus(stockStatus, `${result.uploaded} loginoplysninger blev uploadet.`);
    } else {
      showStatus(stockStatus, `${result.uploaded} loginoplysninger blev uploadet, men lageroversigten kunne ikke genindlæses.`, true);
    }
  } catch (error) {
    console.error("Could not upload product stock.", error);
    showStatus(stockStatus, error.message, true);
  } finally {
    stockUploadButton.disabled = false;
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  newProductButton.disabled = true;
  showStatus(formStatus, "Gemmer …");

  try {
    const selectedFile = imageInput.files[0];
    if (selectedFile) {
      await uploadProductImage(selectedFile);
      imageInput.value = "";
    }

    const payload = {
      slug: document.querySelector("#product-slug").value.trim(),
      name: document.querySelector("#product-name").value.trim(),
      category: document.querySelector("#product-category").value,
      price: Number(document.querySelector("#product-price").value),
      compareAtPrice: document.querySelector("#product-compare-price").value
        ? Number(document.querySelector("#product-compare-price").value)
        : null,
      description: document.querySelector("#product-description").value,
      details: collectDetails(),
      imageKey: currentImageKey,
      active: document.querySelector("#product-active").checked
    };
    const isEditing = currentProduct !== null;
    await requestJson(
      isEditing
        ? `/api/admin/products/${encodeURIComponent(currentProduct.slug)}`
        : "/api/admin/products",
      {
        method: isEditing ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      }
    );

    closeEditor();
    if (await loadProducts()) {
      showStatus(listStatus, "Produktet blev gemt.");
    } else {
      showStatus(listStatus, "Produktet blev gemt, men kataloget kunne ikke genindlæses. Prøv at genindlæse.", true);
    }
  } catch (error) {
    console.error("Could not save product.", error);
    showStatus(formStatus, error.message, true);
  } finally {
    newProductButton.disabled = false;
  }
});

async function toggleProduct(product) {
  try {
    if (product.active) {
      await requestJson(`/api/admin/products/${encodeURIComponent(product.slug)}`, {
        method: "DELETE"
      });
    } else {
      await requestJson(`/api/admin/products/${encodeURIComponent(product.slug)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...product,
          compareAtPrice: product.compareAtPrice ?? null,
          active: true
        })
      });
    }
    if (await loadProducts()) {
      showStatus(listStatus, product.active ? "Produktet er skjult." : "Produktet er synligt igen.");
    } else {
      showStatus(listStatus, "Synligheden blev ændret, men kataloget kunne ikke genindlæses. Prøv at genindlæse.", true);
    }
  } catch (error) {
    console.error("Could not change product visibility.", error);
    showStatus(listStatus, error.message, true);
  }
}

async function permanentlyDeleteProduct(product) {
  const confirmed = window.confirm(
    `Slet "${product.name}" permanent? Produktet kan ikke gendannes. Eksisterende ordre bevares.`
  );
  if (!confirmed) return;

  try {
    const result = await requestJson(
      `/api/admin/products/${encodeURIComponent(product.slug)}?permanent=1`,
      { method: "DELETE" }
    );
    if (await loadProducts()) {
      showStatus(
        listStatus,
        result.cleanupWarning || "Produktet blev slettet permanent.",
        Boolean(result.cleanupWarning)
      );
    } else {
      showStatus(listStatus, "Produktet blev slettet, men kataloget kunne ikke genindlæses. Prøv at genindlæse.", true);
    }
  } catch (error) {
    console.error("Could not permanently delete product.", error);
    showStatus(listStatus, error.message, true);
  }
}

imageInput.addEventListener("change", () => {
  clearPreviewUrl();
  const [file] = imageInput.files;
  if (file) {
    previewUrl = URL.createObjectURL(file);
    updateImagePreview(previewUrl);
  } else if (currentProduct?.icon) {
    updateImagePreview(currentProduct.icon);
  } else {
    updateImagePreview("");
  }
});

newProductButton.addEventListener("click", () => {
  if (editorPanel.hidden) {
    openNewProduct();
  } else {
    form.requestSubmit();
  }
});
document.querySelector("#cancel-edit").addEventListener("click", closeEditor);
document.querySelector("#reload-products").addEventListener("click", loadProducts);
document.querySelector("#reload-metrics").addEventListener("click", loadMetrics);
document.querySelector("#reload-payment-reviews").addEventListener("click", loadPaymentReviews);
document.querySelector("#add-detail").addEventListener("click", () => {
  if (detailList.children.length >= 20) {
    showStatus(formStatus, "Et produkt kan have højst 20 detaljer.", true);
    return;
  }
  createDetailRow();
});
stockUploadButton.addEventListener("click", uploadProductStock);
productSearch.addEventListener("input", renderProducts);
monthInput.addEventListener("change", loadMetrics);
monthInput.max = currentMonth;
monthInput.value = currentMonth;
loadProducts();
loadMetrics();
loadPaymentReviews();
