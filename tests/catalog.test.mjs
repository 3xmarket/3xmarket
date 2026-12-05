import test from "node:test";
import assert from "node:assert/strict";
import { InputError, serializeProduct, validateProductInput } from "../functions/_shared.js";
import { onRequestGet, onRequestPost } from "../functions/api/admin/products.js";
import { onRequestDelete } from "../functions/api/admin/products/[slug].js";
import { accessEnvironment, authorizedRequest, withAccessFetch } from "./helpers/access.mjs";

test("product prices are converted to integer øre and accept existing stable IDs", () => {
  const product = validateProductInput({
    slug: "YouTube-Premium",
    name: "YouTube Premium",
    category: "Streaming",
    price: 49.95,
    compareAtPrice: 249.95
  });

  assert.equal(product.priceMinor, 4995);
  assert.equal(product.compareAtPriceMinor, 24995);
  assert.equal(product.active, true);
});

test("product validation rejects unsupported gaming inventory and invalid price comparisons", () => {
  const valid = {
    slug: "item",
    name: "Item",
    category: "Streaming",
    price: 20
  };

  assert.throws(() => validateProductInput({ ...valid, category: "Gaming" }), InputError);
  assert.throws(() => validateProductInput({ ...valid, compareAtPrice: 20 }), InputError);
  assert.throws(() => validateProductInput({ ...valid, price: 1.005 }), InputError);
  assert.throws(() => validateProductInput({
    ...valid,
    details: [{ title: "Link", text: "Unsafe", linkHref: "javascript:alert(1)" }]
  }), InputError);
});

test("product validation accepts existing static image paths containing spaces", () => {
  const product = validateProductInput({
    slug: "youtube-premium",
    name: "YouTube Premium",
    category: "Streaming",
    price: 20,
    imageKey: "pictures/Yt Premium.jpg"
  });

  assert.equal(product.imageKey, "pictures/Yt Premium.jpg");
  assert.throws(() => validateProductInput({
    slug: "new-item",
    name: "New item",
    category: "Andet",
    price: 20,
    imageKey: "new uploaded image.webp"
  }), InputError);
});

test("product responses preserve uploaded image URLs and structured details", () => {
  const product = serializeProduct({
    slug: "item",
    name: "Item",
    category: "Andet",
    price_minor: 1250,
    compare_at_price_minor: null,
    image_key: "abc123.webp",
    description: "Description",
    details_json: '[{"title":"Info","text":"Included"}]',
    active: 1,
    sort_order: 2
  });

  assert.equal(product.price, 12.5);
  assert.equal(product.icon, "/api/images/abc123.webp");
  assert.deepEqual(product.details, [{ title: "Info", text: "Included" }]);
  assert.equal(product.active, true);
});

test("admin product listing includes available and reserved stock counts", async () => {
  const DB = {
    prepare(sql) {
      assert.match(sql, /FROM product_stock/);
      assert.match(sql, /delivered_at IS NOT NULL/);
      return {
        all: async () => ({
          results: [{
            slug: "item",
            name: "Item",
            category: "Andet",
            price_minor: 1250,
            compare_at_price_minor: null,
            image_key: "",
            description: "",
            details_json: "[]",
            active: 1,
            sort_order: 0,
            available_stock: 2,
            reserved_stock: 1
          }]
        })
      };
    }
  };
  const request = authorizedRequest("https://shop.example/api/admin/products");
  const response = await withAccessFetch(
    () => { throw new Error("Unexpected outgoing request."); },
    () => onRequestGet({ request, env: accessEnvironment({ DB }) })
  );
  const [product] = await response.json();

  assert.equal(response.status, 200);
  assert.equal(product.availableQuantity, 2);
  assert.equal(product.reservedQuantity, 1);
  assert.equal(product.soldOut, false);
});

test("admin product creation persists the authoritative price in minor currency units", async () => {
  let storedRow;
  const DB = {
    prepare(sql) {
      return {
        bind(...values) {
          if (sql.startsWith("SELECT slug FROM products")) {
            return { first: async () => null };
          }
          if (sql.startsWith("INSERT INTO products")) {
            return {
              run: async () => {
                storedRow = {
                  slug: values[0],
                  name: values[1],
                  category: values[2],
                  price_minor: values[3],
                  compare_at_price_minor: values[4],
                  image_key: values[5],
                  description: values[6],
                  details_json: values[7],
                  active: values[8],
                  sort_order: 0
                };
              }
            };
          }
          if (sql.startsWith("SELECT slug, name")) {
            return { first: async () => storedRow };
          }
          throw new Error(`Unexpected SQL: ${sql}`);
        }
      };
    }
  };
  const request = authorizedRequest("https://shop.example/api/admin/products", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      slug: "new-item",
      name: "New item",
      category: "Andet",
      price: 12.5
    })
  });
  const response = await withAccessFetch(
    () => { throw new Error("Unexpected outgoing request."); },
    () => onRequestPost({ request, env: accessEnvironment({ DB }) })
  );
  const product = await response.json();

  assert.equal(response.status, 201);
  assert.equal(storedRow.price_minor, 1250);
  assert.equal(product.price, 12.5);
  assert.equal(product.slug, "new-item");
});

test("permanent product deletion preserves an image shared by another product", async () => {
  let imageDeleteCalled = false;
  const DB = {
    prepare(sql) {
      return {
        bind() {
          if (sql.startsWith("SELECT image_key")) {
            return { first: async () => ({ image_key: "shared.webp" }) };
          }
          if (sql.startsWith("DELETE FROM products")) {
            return { run: async () => ({ meta: { changes: 1 } }) };
          }
          if (sql.startsWith("SELECT slug FROM products")) {
            return { first: async () => ({ slug: "another-product" }) };
          }
          throw new Error(`Unexpected SQL: ${sql}`);
        }
      };
    }
  };
  const request = authorizedRequest("https://shop.example/api/admin/products/item?permanent=1", {
    method: "DELETE"
  });
  const response = await withAccessFetch(
    () => { throw new Error("Unexpected outgoing request."); },
    () => onRequestDelete({
      request,
      env: accessEnvironment({
        DB,
        PRODUCT_IMAGES: { delete: async () => { imageDeleteCalled = true; } }
      }),
      params: { slug: "item" }
    })
  );
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.equal(result.deleted, true);
  assert.equal(imageDeleteCalled, false);
});
