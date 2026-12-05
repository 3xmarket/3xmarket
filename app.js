let products = [];
const currencyFormatter = new Intl.NumberFormat("da-DK", {
  style: "currency",
  currency: "DKK"
});
const cartStorageKey = "3x-market-cart";
let cartItems = new Map();
let cartMenuElements;
let checkoutElements;

function formatPrice(price) {
  return currencyFormatter.format(price);
}

function isProductSoldOut(product) {
  return product.soldOut === true || product.availableQuantity === 0;
}

function getProductOptions(product) {
  if (product.options === undefined) return [];
  if (!Array.isArray(product.options) || product.options.length === 0) {
    throw new TypeError(`Product ${product.slug} must define a non-empty options list.`);
  }
  if (typeof product.optionLabel !== "string" || !product.optionLabel.trim()) {
    throw new TypeError(`Product ${product.slug} must define an optionLabel.`);
  }

  const optionIds = new Set();
  product.options.forEach((option) => {
    if (!option
      || typeof option.id !== "string"
      || !option.id.trim()
      || typeof option.label !== "string"
      || !option.label.trim()
      || !Number.isFinite(option.price)
      || option.price < 0
      || optionIds.has(option.id)) {
      throw new TypeError(`Product ${product.slug} has an invalid option definition.`);
    }
    optionIds.add(option.id);
  });

  return product.options;
}

function formatProductPrice(product) {
  const options = getProductOptions(product);
  if (!options.length) return formatPrice(product.price);

  const prices = options.map((option) => option.price);
  const lowestPrice = Math.min(...prices);
  const highestPrice = Math.max(...prices);
  return lowestPrice === highestPrice
    ? formatPrice(lowestPrice)
    : `${formatPrice(lowestPrice)} – ${formatPrice(highestPrice)}`;
}

function setProductPrice(element, product, formattedPrice) {
  element.replaceChildren();
  if (product.compareAtPrice !== undefined) {
    if (getProductOptions(product).length
      || !Number.isFinite(product.price)
      || !Number.isFinite(product.compareAtPrice)
      || product.compareAtPrice <= product.price) {
      throw new TypeError(`Product ${product.slug} has an invalid compareAtPrice.`);
    }

    const originalPrice = document.createElement("s");
    originalPrice.className = "price-original";
    originalPrice.textContent = formatPrice(product.compareAtPrice);
    element.append(originalPrice);
  }

  const currentPrice = document.createElement("span");
  currentPrice.className = "price-current";
  currentPrice.textContent = formattedPrice;
  element.append(currentPrice);
}

function getCartItemKey(slug, optionId) {
  return JSON.stringify([slug, optionId || null]);
}

function loadCart() {
  const savedCart = window.localStorage.getItem(cartStorageKey);
  if (!savedCart) return new Map();

  let savedItems;
  try {
    savedItems = JSON.parse(savedCart);
  } catch (error) {
    console.error("Could not load the saved cart; starting with an empty cart.", error);
    return new Map();
  }

  if (!Array.isArray(savedItems)) {
    console.error(
      "Could not load the saved cart; starting with an empty cart.",
      new TypeError("The saved cart must be a list.")
    );
    return new Map();
  }

  const loadedItems = new Map();
  savedItems.forEach((item) => {
    if (!item || !Number.isInteger(item.quantity) || item.quantity <= 0) return;

    const product = products.find((candidate) => candidate.slug === item.slug);
    if (!product) return;

    const optionId = item.optionId === undefined ? null : item.optionId;
    if (optionId !== null) {
      if (typeof optionId !== "string"
        || !getProductOptions(product).some((option) => option.id === optionId)) return;
    } else if (getProductOptions(product).length && !Number.isFinite(product.price)) {
      return;
    }

    const key = getCartItemKey(item.slug, optionId);
    const existingItem = loadedItems.get(key);
    loadedItems.set(key, {
      slug: item.slug,
      optionId,
      quantity: (existingItem ? existingItem.quantity : 0) + item.quantity
    });
  });
  return loadedItems;
}

function saveCart(updatedItems) {
  window.localStorage.setItem(
    cartStorageKey,
    JSON.stringify([...updatedItems.values()].map(({ slug, optionId, quantity }) => (
      optionId ? { slug, optionId, quantity } : { slug, quantity }
    )))
  );
  cartItems = updatedItems;
  renderCart();
}

function addProductToCart(product, optionId = null) {
  if (isProductSoldOut(product)) {
    throw new RangeError(`Product ${product.slug} is sold out.`);
  }
  if (optionId && !getProductOptions(product).some((option) => option.id === optionId)) {
    throw new RangeError(`Product ${product.slug} does not have option ${optionId}.`);
  }

  const key = getCartItemKey(product.slug, optionId);
  const existingItem = cartItems.get(key);
  if (Number.isInteger(product.availableQuantity)
    && existingItem
    && existingItem.quantity >= product.availableQuantity) {
    throw new RangeError(`Product ${product.slug} is out of stock.`);
  }
  const updatedItems = new Map(cartItems);
  updatedItems.set(key, {
    slug: product.slug,
    optionId,
    quantity: existingItem ? existingItem.quantity + 1 : 1
  });
  saveCart(updatedItems);
}

function createProductIcon(product, className) {
  const wrapper = document.createElement("div");
  wrapper.className = className;

  if (product.icon) {
    const image = document.createElement("img");
    image.src = product.icon;
    image.alt = "";
    image.loading = "lazy";
    wrapper.append(image);
  } else {
    const placeholder = document.createElement("span");
    placeholder.className = "icon-placeholder";
    placeholder.textContent = product.name.trim().charAt(0).toUpperCase();
    placeholder.setAttribute("aria-hidden", "true");
    wrapper.append(placeholder);
  }

  return wrapper;
}

function createAddToCartButton(product, getSelectedOptionId = () => null) {
  const soldOut = isProductSoldOut(product);
  const button = document.createElement("button");
  button.className = "button button-primary add-to-cart-button";
  button.type = "button";
  button.disabled = soldOut;
  const label = document.createElement("span");
  label.textContent = soldOut ? "Udsolgt" : "Læg i kurv";
  const icon = document.createElement("span");
  icon.className = "add-to-cart-icon";
  icon.setAttribute("aria-hidden", "true");
  icon.textContent = soldOut ? "×" : "+";
  button.append(label, icon);
  if (!soldOut) {
    button.addEventListener("click", () => {
      addProductToCart(product, getSelectedOptionId());
      button.classList.add("is-added");
      label.textContent = "Tilføjet";
      icon.textContent = "✓";
      window.setTimeout(() => {
        button.classList.remove("is-added");
        label.textContent = "Læg i kurv";
        icon.textContent = "+";
      }, 1200);
    });
  }
  return button;
}

function createProductOptionSelector(product, onOptionChange) {
  const selector = document.createElement("div");
  selector.className = "product-option-selector";

  const label = document.createElement("label");
  label.className = "product-option-label";
  label.textContent = product.optionLabel;

  const select = document.createElement("select");
  select.className = "product-option-select";
  select.id = `product-option-${product.slug}`;
  select.required = true;
  select.disabled = isProductSoldOut(product);
  label.htmlFor = select.id;

  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.disabled = true;
  placeholder.selected = true;
  placeholder.textContent = "Vælg en mulighed";
  select.append(placeholder);

  getProductOptions(product).forEach((productOption) => {
    const option = document.createElement("option");
    option.value = productOption.id;
    option.textContent = `${productOption.label} — ${formatPrice(productOption.price)}`;
    select.append(option);
  });

  select.addEventListener("change", () => {
    const selectedOption = getProductOptions(product)
      .find((option) => option.id === select.value);
    onOptionChange(selectedOption || null);
  });

  selector.append(label, select);
  return selector;
}

function createCatalogAction(product) {
  if (isProductSoldOut(product)) return createAddToCartButton(product);
  if (!getProductOptions(product).length) return createAddToCartButton(product);

  const link = document.createElement("a");
  link.className = "button button-primary product-option-link";
  link.href = getProductDetailUrl(product);
  link.setAttribute("aria-label", `Vælg mulighed for ${product.name}`);

  const label = document.createElement("span");
  label.textContent = "Vælg mulighed";
  const icon = document.createElement("span");
  icon.className = "add-to-cart-icon";
  icon.setAttribute("aria-hidden", "true");
  icon.textContent = "→";
  link.append(label, icon);
  return link;
}

function getProductDetailUrl(product) {
  return `product.html?slug=${encodeURIComponent(product.slug)}`;
}

let activeCatalogCategory = "all";

function renderCatalog(searchTerm = "") {
  const grid = document.querySelector("#product-grid");
  if (!grid) return;

  const query = searchTerm.trim().toLowerCase();
  const matchingProducts = products.filter((product) => (
    product.name.toLowerCase().includes(query)
    && (activeCatalogCategory === "all" || product.category === activeCatalogCategory)
  ));
  const fragment = document.createDocumentFragment();
  matchingProducts.forEach((product) => {
    const card = document.createElement("article");
    card.className = "product-card";
    const link = document.createElement("a");
    link.className = "product-card-link";
    link.href = getProductDetailUrl(product);
    link.setAttribute("aria-label", `${product.name} – ${formatProductPrice(product)} Se detaljer`);
    link.append(createProductIcon(product, "product-card-icon"));

    const info = document.createElement("div");
    info.className = "product-card-info";
    const name = document.createElement("h2");
    name.textContent = product.name;
    const price = document.createElement("p");
    price.className = "product-price";
    setProductPrice(price, product, formatProductPrice(product));
    info.append(name, price);
    if (isProductSoldOut(product)) info.append(createProductSoldOutLabel());
    link.append(info);
    card.append(link, createCatalogAction(product));
    fragment.append(card);
  });
  grid.replaceChildren(fragment);

  const status = document.querySelector("#catalog-search-status");
  if (status) {
    status.hidden = !query && activeCatalogCategory === "all";
    if (matchingProducts.length) {
      const categoryLabel = activeCatalogCategory === "all"
        ? ""
        : ` i kategorien ${activeCatalogCategory}`;
      status.textContent = `${matchingProducts.length} produkt${matchingProducts.length === 1 ? "" : "er"} fundet${categoryLabel}.`;
    } else {
      status.textContent = query
        ? `Ingen produkter fundet${activeCatalogCategory === "all" ? "" : ` i kategorien ${activeCatalogCategory}`}. Prøv en anden søgning.`
        : `Der er ingen produkter i kategorien ${activeCatalogCategory} endnu.`;
    }
  }
}

function createProductSoldOutLabel() {
  const label = document.createElement("span");
  label.className = "product-stock-status";
  label.textContent = "Udsolgt";
  return label;
}

function initializeCatalogSearch() {
  const search = document.querySelector("#catalog-search");
  const categoryButtons = document.querySelectorAll(".category-filter");

  if (search) {
    search.addEventListener("input", () => renderCatalog(search.value));
  }

  categoryButtons.forEach((button) => {
    button.addEventListener("click", () => {
      activeCatalogCategory = button.dataset.category;
      categoryButtons.forEach((categoryButton) => {
        categoryButton.setAttribute("aria-pressed", String(categoryButton === button));
      });
      renderCatalog(search ? search.value : "");
    });
  });
}

function renderDetail() {
  const detail = document.querySelector("#product-detail");
  if (!detail) return;

  const searchParams = new URLSearchParams(window.location.search);
  const productSlug = searchParams.get("slug");
  const product = products.find((item) => item.slug === productSlug)
    || products.find((item) => item.name === searchParams.get("name"));
  if (!product) {
    document.querySelector("#detail-not-found").hidden = false;
    return;
  }

  document.title = `${product.name} | 3X Market`;
  document.querySelector("#breadcrumb-product").textContent = product.name;
  const icon = createProductIcon(product, "detail-icon");
  detail.append(icon);

  const info = document.createElement("div");
  info.className = "detail-info";
  const name = document.createElement("h1");
  name.textContent = product.name;
  const description = document.createElement("p");
  description.className = "detail-description";
  description.textContent = product.description || "";
  const price = document.createElement("p");
  price.className = "detail-price";
  const options = getProductOptions(product);
  let selectedOptionId = null;
  const addButton = createAddToCartButton(product, () => selectedOptionId);

  const detailsHeading = document.createElement("h2");
  detailsHeading.className = "details-heading";
  detailsHeading.textContent = "Produktdetaljer";
  const details = document.createElement("ul");
  details.className = "details-copy";
  product.details.forEach((detail) => {
    const item = document.createElement("li");
    const title = document.createElement("strong");
    title.textContent = detail.title;
    item.append(title, document.createTextNode(` — ${detail.text}`));
    if (detail.linkHref && detail.linkText) {
      const link = document.createElement("a");
      link.href = detail.linkHref;
      link.textContent = detail.linkText;
      item.append(link);
    }
    details.append(item);
  });

  info.append(name);
  if (description.textContent) info.append(description);
  if (isProductSoldOut(product)) info.append(createProductSoldOutLabel());

  if (options.length) {
    price.textContent = formatProductPrice(product);
    addButton.disabled = true;

    const purchaseOptions = document.createElement("div");
    purchaseOptions.className = "detail-purchase-options";
    const selector = createProductOptionSelector(product, (selectedOption) => {
      selectedOptionId = selectedOption ? selectedOption.id : null;
      price.textContent = selectedOption
        ? formatPrice(selectedOption.price)
        : formatProductPrice(product);
      addButton.disabled = isProductSoldOut(product) || !selectedOption;
    });
    purchaseOptions.append(price, selector);
    info.append(purchaseOptions, addButton, detailsHeading, details);
  } else {
    setProductPrice(price, product, formatPrice(product.price));
    info.append(price, addButton, detailsHeading, details);
  }
  detail.append(info);
  detail.hidden = false;
}

function initializeResultCounters() {
  const counters = document.querySelectorAll(".result-value");
  if (!counters.length) return;

  const formatterFor = (decimals) => new Intl.NumberFormat("da-DK", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  });

  const showFinalValue = (counter) => {
    const number = counter.querySelector(".result-number");
    const decimals = Number(number.dataset.decimals);
    number.textContent = formatterFor(decimals).format(Number(counter.dataset.count));
  };

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reducedMotion) {
    counters.forEach(showFinalValue);
    return;
  }

  const animateCounter = (counter) => {
    const number = counter.querySelector(".result-number");
    const target = Number(counter.dataset.count);
    const decimals = Number(number.dataset.decimals);
    const formatter = formatterFor(decimals);
    const duration = 1800;
    let startTime;

    const update = (timestamp) => {
      if (startTime === undefined) startTime = timestamp;
      const progress = Math.min((timestamp - startTime) / duration, 1);
      const easedProgress = 1 - (1 - progress) ** 3;
      number.textContent = formatter.format(target * easedProgress);

      if (progress < 1) {
        window.requestAnimationFrame(update);
      } else {
        showFinalValue(counter);
      }
    };

    number.textContent = formatter.format(0);
    window.requestAnimationFrame(update);
  };

  if (!("IntersectionObserver" in window)) {
    counters.forEach(animateCounter);
    return;
  }

  const observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      animateCounter(entry.target);
      observer.unobserve(entry.target);
    });
  }, { threshold: 0.25 });

  counters.forEach((counter) => observer.observe(counter));
}

function initializeBackgroundLighting() {
  let targetX = 50;
  let targetY = 50;
  let currentX = 50;
  let currentY = 50;
  let animationFrame;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  const updateLightPosition = () => {
    currentX += (targetX - currentX) * 0.28;
    currentY += (targetY - currentY) * 0.28;
    document.body.style.setProperty("--light-x", `${currentX}%`);
    document.body.style.setProperty("--light-y", `${currentY}%`);

    if (Math.abs(targetX - currentX) < 0.1 && Math.abs(targetY - currentY) < 0.1) {
      currentX = targetX;
      currentY = targetY;
      document.body.style.setProperty("--light-x", `${currentX}%`);
      document.body.style.setProperty("--light-y", `${currentY}%`);
      animationFrame = undefined;
      return;
    }

    animationFrame = window.requestAnimationFrame(updateLightPosition);
  };

  document.addEventListener("pointermove", (event) => {
    if (event.pointerType !== "mouse") return;

    targetX = (event.clientX / window.innerWidth) * 100;
    targetY = (event.clientY / window.innerHeight) * 100;
    if (reducedMotion.matches) {
      currentX = targetX;
      currentY = targetY;
      document.body.style.setProperty("--light-x", `${currentX}%`);
      document.body.style.setProperty("--light-y", `${currentY}%`);
      return;
    }

    if (animationFrame === undefined) {
      animationFrame = window.requestAnimationFrame(updateLightPosition);
    }
  }, { passive: true });
}

function getCartEntries() {
  return [...cartItems.values()]
    .map((cartLine) => {
      const product = products.find((item) => item.slug === cartLine.slug);
      const option = product && cartLine.optionId
        ? getProductOptions(product).find((item) => item.id === cartLine.optionId)
        : null;
      return { cartLine, product, option };
    })
    .filter((entry) => entry.product && (!entry.cartLine.optionId || entry.option));
}

function initializeCartMenu() {
  const button = document.querySelector(".cart-button");
  const header = document.querySelector(".brand-header");
  if (!button || !header) return;

  const count = document.createElement("span");
  count.className = "cart-count";
  count.hidden = true;
  button.append(count);

  const menu = document.createElement("section");
  menu.className = "cart-menu";
  menu.id = "cart-menu";
  menu.setAttribute("aria-label", "Indkøbskurv");
  menu.hidden = true;

  const heading = document.createElement("h2");
  heading.textContent = "Din kurv";
  const closeButton = document.createElement("button");
  closeButton.className = "cart-menu-close";
  closeButton.type = "button";
  closeButton.setAttribute("aria-label", "Luk kurv");
  closeButton.textContent = "×";
  const emptyMessage = document.createElement("p");
  emptyMessage.className = "cart-empty";
  emptyMessage.textContent = "Din kurv er tom.";
  const items = document.createElement("ul");
  items.className = "cart-items";
  const total = document.createElement("div");
  total.className = "cart-total";
  const totalLabel = document.createElement("span");
  totalLabel.textContent = "I alt";
  const totalPrice = document.createElement("strong");
  total.append(totalLabel, totalPrice);
  const checkoutStatus = document.createElement("p");
  checkoutStatus.className = "cart-checkout-status";
  checkoutStatus.setAttribute("role", "status");
  checkoutStatus.hidden = true;
  const checkoutButton = document.createElement("button");
  checkoutButton.className = "button button-primary cart-checkout-button";
  checkoutButton.type = "button";
  checkoutButton.textContent = "Gå til betaling";
  menu.append(heading, closeButton, emptyMessage, items, total, checkoutStatus, checkoutButton);
  header.append(menu);
  cartMenuElements = { button, count, menu, emptyMessage, items, total, totalPrice, checkoutStatus, checkoutButton };

  button.setAttribute("aria-controls", menu.id);
  button.setAttribute("aria-expanded", "false");

  const closeMenu = () => {
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
  };
  const toggleMenu = () => {
    menu.hidden = !menu.hidden;
    button.setAttribute("aria-expanded", String(!menu.hidden));
  };

  button.addEventListener("click", toggleMenu);
  checkoutButton.addEventListener("click", () => {
    window.location.href = "checkout.html";
  });
  closeButton.addEventListener("click", closeMenu);
  document.addEventListener("click", (event) => {
    if (!menu.hidden
      && !menu.contains(event.target)
      && !button.contains(event.target)
      && !event.target.closest(".add-to-cart-button")) {
      closeMenu();
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !menu.hidden) {
      closeMenu();
      button.focus();
    }
  });
  window.addEventListener("storage", (event) => {
    if (event.key !== cartStorageKey && event.key !== null) return;
    cartItems = loadCart();
    renderCart();
  });
  renderCart();
}

function renderCart() {
  const entries = getCartEntries();
  if (cartMenuElements) {
    const hasSoldOutItems = entries.some(({ product }) => isProductSoldOut(product));
    const itemCount = entries.reduce((sum, entry) => sum + entry.cartLine.quantity, 0);
    const totalPrice = entries.reduce((sum, entry) => (
      sum + (entry.option ? entry.option.price : entry.product.price) * entry.cartLine.quantity
    ), 0);
    const fragment = document.createDocumentFragment();

    entries.forEach(({ cartLine, product, option }) => {
      const quantity = cartLine.quantity;
      const itemName = option ? `${product.name} — ${option.label}` : product.name;
      const item = document.createElement("li");
      item.className = "cart-item";
      const info = document.createElement("div");
      info.className = "cart-item-info";
      const name = document.createElement("span");
      name.className = "cart-item-name";
      name.textContent = itemName;
      const price = document.createElement("span");
      price.className = "cart-item-price";
      price.textContent = formatPrice((option ? option.price : product.price) * quantity);
      info.append(name, price);
      if (isProductSoldOut(product)) info.append(createProductSoldOutLabel());

      const controls = createCartItemControls(cartLine, itemName, quantity, isProductSoldOut(product));
      item.append(info, controls);
      fragment.append(item);
    });

    cartMenuElements.items.replaceChildren(fragment);
    cartMenuElements.emptyMessage.hidden = entries.length > 0;
    cartMenuElements.items.hidden = entries.length === 0;
    cartMenuElements.total.hidden = entries.length === 0;
    cartMenuElements.checkoutButton.disabled = entries.length === 0 || hasSoldOutItems;
    cartMenuElements.checkoutStatus.hidden = !hasSoldOutItems;
    cartMenuElements.checkoutStatus.textContent = hasSoldOutItems
      ? "Fjern udsolgte produkter fra kurven for at fortsætte."
      : "";
    cartMenuElements.totalPrice.textContent = formatPrice(totalPrice);
    cartMenuElements.count.textContent = String(itemCount);
    cartMenuElements.count.hidden = itemCount === 0;
    cartMenuElements.button.setAttribute(
      "aria-label",
      itemCount ? `Kurv, ${itemCount} ${itemCount === 1 ? "vare" : "varer"}` : "Kurv"
    );
  }

  renderCheckout(entries);
}

function createCartItemControls(cartLine, itemName, quantity, soldOut, showQuantityLabel = false) {
  const controls = document.createElement("div");
  controls.className = showQuantityLabel
    ? "cart-item-controls checkout-item-controls"
    : "cart-item-controls";
  if (showQuantityLabel) {
    const quantityText = document.createElement("span");
    quantityText.className = "checkout-item-quantity-label";
    quantityText.textContent = "Antal:";
    controls.append(quantityText);
  }

  const decrease = document.createElement("button");
  decrease.type = "button";
  decrease.textContent = "−";
  decrease.setAttribute("aria-label", `Fjern én ${itemName} fra kurven`);
  decrease.addEventListener("click", (event) => {
    event.stopPropagation();
    changeCartQuantity(cartLine, quantity - 1);
  });

  const quantityLabel = document.createElement("span");
  quantityLabel.textContent = String(quantity);
  quantityLabel.setAttribute("aria-label", `Antal: ${quantity}`);

  const increase = document.createElement("button");
  increase.type = "button";
  increase.textContent = "+";
  const cartProduct = products.find((product) => product.slug === cartLine.slug);
  increase.disabled = soldOut
    || (Number.isInteger(cartProduct?.availableQuantity)
      && quantity >= cartProduct.availableQuantity);
  increase.setAttribute("aria-label", `Tilføj én ${itemName} mere`);
  increase.addEventListener("click", (event) => {
    event.stopPropagation();
    changeCartQuantity(cartLine, quantity + 1);
  });

  const remove = document.createElement("button");
  remove.className = "cart-item-remove";
  remove.type = "button";
  remove.title = `Fjern ${itemName} fra kurven`;
  remove.setAttribute("aria-label", `Fjern ${itemName} helt fra kurven`);
  remove.addEventListener("click", (event) => {
    event.stopPropagation();
    changeCartQuantity(cartLine, 0);
  });

  const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M4 7h16M10 11v6M14 11v6M5 7l1 14h12l1-14M9 7V4h6v3");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.8");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  icon.append(path);
  remove.append(icon);

  controls.append(decrease, quantityLabel, increase, remove);
  return controls;
}

async function initializePaidDelivery() {
  const claimUrl = window.localStorage.getItem("3x-market-last-claim");
  if (!claimUrl) return;
  const status = document.querySelector("#checkout-status");
  if (!status) return;

  status.hidden = false;
  status.textContent = "Kontrollerer betaling og leverer dine kontooplysninger …";
  try {
    const claim = new URL(claimUrl);
    const order = claim.searchParams.get("order");
    const token = claim.searchParams.get("token");
    const statusUrl = new URL("/api/orders/status", window.location.origin);
    statusUrl.searchParams.set("order", order);
    statusUrl.searchParams.set("token", token);
    const statusResponse = await fetch(statusUrl);
    const statusData = await statusResponse.json();
    if (!statusResponse.ok) throw new Error(statusData.error || "Ordren kunne ikke kontrolleres.");
    if (statusData.status !== "paid") {
      status.textContent = "Betalingen er ikke registreret endnu. Lad siden være åben, eller prøv igen om lidt.";
      return;
    }
    const claimResponse = await fetch(claimUrl);
    const delivery = await claimResponse.json();
    if (!claimResponse.ok) throw new Error(delivery.error || "Leveringen kunne ikke hentes.");
    status.textContent = delivery.credentials
      .map((item) => `${item.productSlug}: ${item.credential}`)
      .join("\n");
  } catch (error) {
    status.textContent = error.message || "Leveringen kunne ikke kontrolleres.";
  }
}

function initializeCheckout() {
  initializePaidDelivery();
  const summary = document.querySelector("#checkout-summary");
  if (!summary) return;

  checkoutElements = {
    summary,
    empty: document.querySelector("#checkout-empty"),
    items: document.querySelector("#checkout-items"),
    total: document.querySelector("#checkout-total"),
    email: document.querySelector("#checkout-email"),
    terms: document.querySelector("#accept-terms"),
    termsSection: document.querySelector("#checkout-terms"),
    payButton: document.querySelector("#checkout-pay"),
    status: document.querySelector("#checkout-status")
  };
  checkoutElements.email.addEventListener("input", () => renderCheckout());
  checkoutElements.terms.addEventListener("change", () => renderCheckout());
  checkoutElements.payButton.addEventListener("click", async () => {
    if (checkoutElements.payButton.disabled) return;

    checkoutElements.payButton.disabled = true;
    checkoutElements.status.hidden = false;
    let statusMessage = "Kontrollerer betalingsmuligheder …";
    checkoutElements.status.textContent = statusMessage;
    try {
      const response = await fetch("/api/checkout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json"
        },
        body: JSON.stringify({
          email: checkoutElements.email.value,
          items: [...cartItems.values()].map(({ slug, quantity }) => ({ slug, quantity }))
        })
      });
      let checkout;
      try {
        checkout = await response.json();
      } catch {
        throw new Error("Betalingsoplysningerne kunne ikke læses.");
      }
      if (!response.ok) {
        throw new Error(checkout.error || "Betalingen kunne ikke oprettes.");
      }
      if (!checkout.redirectUrl) {
        throw new Error("Betalingslinket mangler.");
      }
      if (checkout.claimUrl) {
        window.localStorage.setItem("3x-market-last-claim", checkout.claimUrl);
      }
      window.localStorage.removeItem(cartStorageKey);
      window.location.assign(checkout.redirectUrl);
      return;
    } catch (error) {
      console.error("Could not create PayGate checkout.", error);
      statusMessage = error.message || "Betaling kunne ikke oprettes. Prøv igen senere.";
    } finally {
      if (window.location.pathname.endsWith("/checkout.html")) {
        renderCheckout();
        checkoutElements.status.hidden = false;
        checkoutElements.status.textContent = statusMessage;
      }
    }
  });
  renderCheckout();
}

function renderCheckout(entries = getCartEntries()) {
  if (!checkoutElements) return;

  const hasItems = entries.length > 0;
  const hasSoldOutItems = entries.some(({ product }) => isProductSoldOut(product));
  const fragment = document.createDocumentFragment();
  let totalPrice = 0;

  entries.forEach(({ cartLine, product, option }) => {
    const unitPrice = option ? option.price : product.price;
    const lineTotal = unitPrice * cartLine.quantity;
    totalPrice += lineTotal;

    const item = document.createElement("li");
    item.className = "checkout-item";
    const info = document.createElement("div");
    info.className = "checkout-item-info";
    const name = document.createElement("span");
    name.className = "checkout-item-name";
    name.textContent = option ? `${product.name} — ${option.label}` : product.name;
    const controls = createCartItemControls(
      cartLine,
      option ? `${product.name} — ${option.label}` : product.name,
      cartLine.quantity,
      isProductSoldOut(product),
      true
    );
    info.append(name, controls);
    const price = document.createElement("strong");
    price.className = "checkout-item-price";
    price.textContent = formatPrice(lineTotal);
    item.append(info, price);
    fragment.append(item);
  });

  checkoutElements.items.replaceChildren(fragment);
  checkoutElements.summary.hidden = !hasItems;
  checkoutElements.empty.hidden = hasItems;
  checkoutElements.termsSection.hidden = !hasItems;
  checkoutElements.total.textContent = formatPrice(totalPrice);
  checkoutElements.status.hidden = !hasSoldOutItems;
  checkoutElements.status.textContent = hasSoldOutItems
    ? "Fjern udsolgte produkter fra kurven for at fortsætte."
    : "";
  checkoutElements.payButton.disabled = !hasItems
    || hasSoldOutItems
    || !checkoutElements.terms.checked
    || !checkoutElements.email.checkValidity();
}

function changeCartQuantity(cartLine, quantity) {
  const updatedItems = new Map(cartItems);
  const key = getCartItemKey(cartLine.slug, cartLine.optionId);
  if (quantity > 0) {
    updatedItems.set(key, { ...cartLine, quantity });
  } else {
    updatedItems.delete(key);
  }
  saveCart(updatedItems);
}

async function initializeStorefront() {
  initializeBackgroundLighting();
  initializeCartMenu();

  if (document.body.dataset.page === "home") initializeResultCounters();

  let catalog;
  try {
    const response = await fetch("/api/products");
    if (!response.ok) throw new Error(`Catalog request failed with status ${response.status}.`);
    catalog = await response.json();
    if (!Array.isArray(catalog)) throw new TypeError("The product catalog must be a list.");
  } catch (error) {
    console.error("Could not load the product catalog.", error);
    const main = document.querySelector("main");
    if (main) {
      const status = document.createElement("p");
      status.className = "catalog-load-error";
      status.setAttribute("role", "alert");
      status.textContent = "Produktkataloget kunne ikke indlæses. Prøv igen senere.";
      main.prepend(status);
    }
    return;
  }

  products = catalog;
  cartItems = loadCart();
  renderCart();

  if (document.body.dataset.page === "catalog") {
    renderCatalog();
    initializeCatalogSearch();
  }
  if (document.body.dataset.page === "detail") renderDetail();
  if (document.body.dataset.page === "checkout") initializeCheckout();
}

initializeStorefront();
