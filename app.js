let products = [];
const currencyFormatter = new Intl.NumberFormat("da-DK", {
  style: "currency",
  currency: "DKK"
});
const cartStorageKey = "3x-market-cart";
let cartItems = new Map();
let cartMenuElements;
let checkoutElements;
let paymentAvailable = false;
let orderPollTimer;

function formatPrice(price) {
  return currencyFormatter.format(price);
}

function isProductSoldOut(product) {
  return product.soldOut === true;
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
  increase.disabled = soldOut;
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

function initializeCheckout() {
  const summary = document.querySelector("#checkout-summary");
  if (!summary) return;

  checkoutElements = {
    summary,
    empty: document.querySelector("#checkout-empty"),
    items: document.querySelector("#checkout-items"),
    total: document.querySelector("#checkout-total"),
    terms: document.querySelector("#accept-terms"),
    termsSection: document.querySelector("#checkout-terms"),
    payButton: document.querySelector("#checkout-pay"),
    status: document.querySelector("#checkout-status"),
    email: document.querySelector("#checkout-email"),
    progress: document.querySelector("#order-progress"),
    orderStatus: document.querySelector("#order-status"),
    orderReferenceLabel: document.querySelector("#order-reference-label"),
    orderReference: document.querySelector("#order-reference"),
    paymentLink: document.querySelector("#payment-link"),
    deliveryWarning: document.querySelector("#delivery-warning"),
    revealButton: document.querySelector("#reveal-credentials"),
    deliveredCredentials: document.querySelector("#delivered-credentials")
  };
  checkoutElements.terms.addEventListener("change", () => renderCheckout());
  checkoutElements.payButton.addEventListener("click", startCheckout);

  const orderToken = new URLSearchParams(window.location.hash.slice(1)).get("order");
  if (orderToken && /^[A-Za-z0-9_-]{43}$/.test(orderToken)) {
    showOrderProgress(orderToken);
    checkOrderStatus(orderToken);
    return;
  }

  renderCheckout();
  loadPaymentAvailability();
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
  checkoutElements.status.hidden = !hasSoldOutItems && paymentAvailable;
  checkoutElements.status.classList.toggle("is-error", !paymentAvailable);
  checkoutElements.status.textContent = hasSoldOutItems
    ? "Fjern udsolgte produkter fra kurven for at fortsætte."
    : paymentAvailable
      ? ""
      : "Betaling er endnu ikke konfigureret. Prøv igen senere.";
  checkoutElements.payButton.disabled = !hasItems
    || hasSoldOutItems
    || !paymentAvailable
    || !checkoutElements.terms.checked;
}

async function loadPaymentAvailability() {
  try {
    const response = await fetch("/api/payment/availability");
    if (!response.ok) throw new Error(`Payment availability request failed (HTTP ${response.status}).`);
    const result = await response.json();
    paymentAvailable = result.available === true;
  } catch (error) {
    console.error("Could not check payment availability.", error);
    paymentAvailable = false;
  }
  renderCheckout();
}

function showOrderProgress(orderToken) {
  checkoutElements.summary.hidden = true;
  checkoutElements.empty.hidden = true;
  checkoutElements.progress.hidden = false;
  checkoutElements.paymentLink.hidden = true;
  checkoutElements.orderReferenceLabel.hidden = true;
  checkoutElements.revealButton.hidden = true;
  checkoutElements.deliveryWarning.hidden = true;
  checkoutElements.deliveredCredentials.hidden = true;
  checkoutElements.orderStatus.textContent = "Venter på sikker betalingsbekræftelse fra Stripe …";
  checkoutElements.revealButton.addEventListener("click", () => revealCredentials(orderToken));
}

function setOrderStatus(message, isError = false) {
  checkoutElements.orderStatus.textContent = message;
  checkoutElements.orderStatus.classList.toggle("is-error", isError);
}

async function createOrderRequest(entries) {
  const productsToBuy = new Map();
  entries.forEach(({ cartLine }) => {
    productsToBuy.set(
      cartLine.slug,
      (productsToBuy.get(cartLine.slug) || 0) + cartLine.quantity
    );
  });
  const response = await fetch("/api/checkout", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: checkoutElements.email.value.trim(),
      items: [...productsToBuy].map(([slug, quantity]) => ({ slug, quantity }))
    })
  });
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error(`Checkout server returned invalid data (HTTP ${response.status}).`);
  }
  if (!response.ok) throw new Error(result.error || `Checkout failed (HTTP ${response.status}).`);
  return result;
}

async function startCheckout() {
  if (!checkoutElements.email.reportValidity()) return;
  const entries = getCartEntries();
  if (!entries.length || entries.some(({ product, cartLine }) => (
    isProductSoldOut(product) || cartLine.optionId
  ))) {
    renderCheckout();
    return;
  }

  checkoutElements.payButton.disabled = true;
  checkoutElements.status.hidden = false;
  checkoutElements.status.textContent = "Opretter sikker betaling …";
  try {
    const result = await createOrderRequest(entries);
    let paymentUrl;
    try {
      paymentUrl = new URL(result.paymentUrl);
    } catch {
      throw new Error("Checkout returned an invalid payment link.");
    }
    if (
      typeof result.orderToken !== "string"
      || !/^[A-Za-z0-9_-]{43}$/.test(result.orderToken)
      || typeof result.orderReference !== "string"
      || !/^[0-9a-f-]{36}$/i.test(result.orderReference)
      || paymentUrl.protocol !== "https:"
      || paymentUrl.username
      || paymentUrl.password
      || paymentUrl.pathname !== "/process-payment.php"
      || paymentUrl.searchParams.get("provider") !== "stripe"
      || paymentUrl.searchParams.get("currency") !== "EUR"
    ) {
      throw new Error("Checkout returned an invalid order response.");
    }

    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${window.location.search}#order=${encodeURIComponent(result.orderToken)}`
    );
    window.localStorage.removeItem(cartStorageKey);
    cartItems = new Map();
    renderCart();
    showOrderProgress(result.orderToken);
    checkoutElements.orderReference.textContent = result.orderReference;
    checkoutElements.orderReferenceLabel.hidden = false;
    checkoutElements.paymentLink.href = paymentUrl.href;
    checkoutElements.paymentLink.hidden = false;
    setOrderStatus("Ordren er oprettet. Åbn Stripe-betalingen; vi viser dine loginoplysninger her, når betalingen er bekræftet.");
    checkOrderStatus(result.orderToken);
  } catch (error) {
    console.error("Could not create checkout.", error);
    checkoutElements.status.textContent = error.message;
    checkoutElements.status.classList.add("is-error");
    checkoutElements.status.hidden = false;
    checkoutElements.payButton.disabled = false;
  }
}

async function checkOrderStatus(orderToken) {
  if (orderPollTimer) window.clearTimeout(orderPollTimer);
  try {
    const response = await fetch("/api/orders/status", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orderToken })
    });
    const result = await response.json();
    if (response.status === 404) {
      setOrderStatus("Ordren blev ikke fundet. Kontakt support med ordrenummeret, hvis du har betalt.", true);
      return;
    }
    if (!response.ok) throw new Error(result.error || `Order status failed (HTTP ${response.status}).`);
    checkoutElements.orderReference.textContent = result.orderReference;
    checkoutElements.orderReferenceLabel.hidden = false;

    if (result.paymentStatus === "paid" && result.fulfillmentStatus === "ready") {
      checkoutElements.paymentLink.hidden = true;
      checkoutElements.deliveryWarning.hidden = false;
      checkoutElements.revealButton.hidden = false;
      setOrderStatus("Betalingen er bekræftet. Dine loginoplysninger er klar.");
      return;
    }
    if (result.paymentStatus === "paid" && result.fulfillmentStatus === "delivered") {
      checkoutElements.paymentLink.hidden = true;
      checkoutElements.deliveryWarning.hidden = false;
      setOrderStatus("Loginoplysningerne er allerede vist én gang og kan ikke gendannes.");
      return;
    }
    if (result.paymentStatus === "paid" && result.fulfillmentStatus === "needs_review") {
      checkoutElements.paymentLink.hidden = true;
      setOrderStatus("Betalingen er bekræftet, men ordren kræver support. Kontakt os, før du forsøger at betale igen.", true);
      return;
    }
    if (result.paymentStatus === "cancelled") {
      checkoutElements.paymentLink.hidden = true;
      setOrderStatus("Ordren kunne ikke gennemføres. Kontakt support, hvis du allerede har betalt.", true);
      return;
    }
    setOrderStatus("Venter på sikker betalingsbekræftelse fra Stripe …");
  } catch (error) {
    console.error("Could not check order status.", error);
    setOrderStatus("Ordrestatus kunne ikke indlæses. Prøv at genindlæse siden.", true);
  }
  orderPollTimer = window.setTimeout(() => checkOrderStatus(orderToken), 5000);
}

async function copyCredential(value) {
  try {
    await navigator.clipboard.writeText(value);
    setOrderStatus("Kopieret til udklipsholderen.");
  } catch (error) {
    console.error("Could not copy a delivered credential.", error);
    setOrderStatus("Kopiering mislykkedes. Markér loginoplysningen og kopiér den manuelt.", true);
  }
}

function renderDeliveredCredentials(credentials) {
  const fragment = document.createDocumentFragment();
  credentials.forEach((credential) => {
    const item = document.createElement("li");
    item.className = "delivered-credential";
    const productName = document.createElement("strong");
    productName.textContent = credential.productName;
    item.append(productName);
    [
      ["Mail", credential.email],
      ["Adgangskode", credential.password]
    ].forEach(([labelText, value]) => {
      const field = document.createElement("div");
      field.className = "credential-value";
      const label = document.createElement("span");
      label.textContent = labelText;
      const valueText = document.createElement("code");
      valueText.textContent = value;
      const copyButton = document.createElement("button");
      copyButton.className = "button button-secondary";
      copyButton.type = "button";
      copyButton.textContent = `Kopiér ${labelText.toLowerCase()}`;
      copyButton.addEventListener("click", () => copyCredential(value));
      field.append(label, valueText, copyButton);
      item.append(field);
    });
    const pairCopy = document.createElement("button");
    pairCopy.className = "button button-secondary";
    pairCopy.type = "button";
    pairCopy.textContent = "Kopiér mail og adgangskode";
    pairCopy.addEventListener("click", () => copyCredential(
      `Mail: ${credential.email}\nAdgangskode: ${credential.password}`
    ));
    item.append(pairCopy);
    fragment.append(item);
  });
  checkoutElements.deliveredCredentials.replaceChildren(fragment);
  checkoutElements.deliveredCredentials.hidden = false;
}

window.addEventListener("pagehide", () => {
  if (!checkoutElements || checkoutElements.deliveredCredentials.hidden) return;
  checkoutElements.deliveredCredentials.replaceChildren();
  checkoutElements.deliveredCredentials.hidden = true;
  setOrderStatus("Loginoplysningerne er allerede vist én gang og kan ikke gendannes.");
});

async function revealCredentials(orderToken) {
  checkoutElements.revealButton.disabled = true;
  setOrderStatus("Henter loginoplysninger én gang …");
  try {
    const response = await fetch("/api/orders/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orderToken })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `Credential delivery failed (HTTP ${response.status}).`);
    if (!Array.isArray(result.credentials) || !result.credentials.length) {
      throw new Error("Order delivery returned no credentials.");
    }
    renderDeliveredCredentials(result.credentials);
    checkoutElements.revealButton.hidden = true;
    checkoutElements.deliveryWarning.hidden = false;
    setOrderStatus("Kopiér dine loginoplysninger nu. De slettes fra lageret og kan ikke vises igen.");
  } catch (error) {
    console.error("Could not reveal order credentials.", error);
    setOrderStatus(error.message, true);
    checkoutElements.revealButton.disabled = false;
  }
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
