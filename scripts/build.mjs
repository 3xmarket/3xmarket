import { cp, copyFile, mkdir, rm } from "node:fs/promises";

const publicFiles = [
  "index.html",
  "products.html",
  "product.html",
  "checkout.html",
  "support.html",
  "terms.html",
  "refund.html",
  "privacy.html",
  "admin.html",
  "styles.css",
  "admin.css",
  "app.js",
  "admin.js",
  "Favicon.png",
  "_routes.json"
];

await rm("dist", { recursive: true, force: true });
await mkdir("dist", { recursive: true });
for (const file of publicFiles) {
  await copyFile(file, `dist/${file}`);
}
await cp("pictures", "dist/pictures", { recursive: true });
