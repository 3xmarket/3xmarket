import { jsonResponse, requireAdminAccess } from "../../_shared.js";

const maxImageBytes = 5 * 1024 * 1024;
const allowedTypes = new Map([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"]
]);

export async function onRequestPost({ request, env }) {
  const accessError = await requireAdminAccess(request, env);
  if (accessError) return accessError;

  let form;
  try {
    form = await request.formData();
  } catch {
    return jsonResponse({ error: "Upload must be a multipart form." }, 400);
  }

  const file = form.get("file");
  if (!file || typeof file.stream !== "function") {
    return jsonResponse({ error: "Choose an image file to upload." }, 400);
  }
  if (!allowedTypes.has(file.type)) {
    return jsonResponse({ error: "Use a JPEG, PNG, or WebP image." }, 415);
  }
  if (file.size <= 0 || file.size > maxImageBytes) {
    return jsonResponse({ error: "Image must be between 1 byte and 5 MB." }, 413);
  }

  const key = `${crypto.randomUUID()}.${allowedTypes.get(file.type)}`;
  await env.PRODUCT_IMAGES.put(key, file.stream(), {
    httpMetadata: {
      contentType: file.type,
      cacheControl: "public, max-age=31536000, immutable"
    }
  });

  return jsonResponse({ imageKey: key }, 201);
}
