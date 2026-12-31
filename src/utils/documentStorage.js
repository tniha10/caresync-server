const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const STORAGE_DIR = path.join(__dirname, "..", "..", "storage", "documents");
const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;

const ALLOWED = {
  pdf: { mime: "application/pdf", ext: "pdf" },
  png: { mime: "image/png", ext: "png" },
  jpg: { mime: "image/jpeg", ext: "jpg" },
  jpeg: { mime: "image/jpeg", ext: "jpg" },
  webp: { mime: "image/webp", ext: "webp" },
};

function ensureStorageDir() {
  fs.mkdirSync(STORAGE_DIR, { recursive: true });
  return STORAGE_DIR;
}

function sniffDocument(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) return null;
  const isPdf = bytes.length >= 5 && bytes.subarray(0, 5).toString("ascii") === "%PDF-";
  if (isPdf) return "pdf";
  const isPng =
    bytes.length >= 8 &&
    bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (isPng) return "png";
  const isJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (isJpeg) return "jpg";
  const isWebp =
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP";
  if (isWebp) return "webp";
  return null;
}

function parseDocumentDataUrl(dataUrl) {
  if (typeof dataUrl !== "string") return { error: "A document file is required." };
  const match = dataUrl.match(/^data:(application\/pdf|image\/png|image\/jpeg|image\/webp);base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) {
    return { error: "Please upload a PDF, PNG, JPG, or WebP document." };
  }
  const mime = match[1];
  const base64 = match[2].replace(/\s/g, "");
  let bytes;
  try {
    bytes = Buffer.from(base64, "base64");
  } catch {
    return { error: "The uploaded document could not be read." };
  }
  if (!bytes.length) return { error: "The document file is empty." };
  if (bytes.length > MAX_DOCUMENT_BYTES) {
    return { error: `Document must be smaller than ${Math.round(MAX_DOCUMENT_BYTES / (1024 * 1024))} MB.` };
  }

  // Re-encode check guards against padded garbage being accepted as "valid" base64.
  const normalized = bytes.toString("base64").replace(/=+$/, "");
  const inputNormalized = base64.replace(/=+$/, "");
  if (normalized !== inputNormalized) {
    return { error: "The uploaded document encoding is invalid." };
  }

  const detected = sniffDocument(bytes);
  if (!detected) {
    return { error: "The uploaded file content does not match an allowed PDF or image document." };
  }
  const allowed = ALLOWED[detected];
  // MIME must be compatible with detected content.
  const mimeOk =
    (detected === "pdf" && mime === "application/pdf") ||
    (detected === "png" && mime === "image/png") ||
    ((detected === "jpg" || detected === "jpeg") && mime === "image/jpeg") ||
    (detected === "webp" && mime === "image/webp");
  if (!mimeOk) {
    return { error: "The document file type does not match its content." };
  }

  return { bytes, kind: detected === "jpg" ? "jpg" : detected, mime: allowed.mime, ext: allowed.ext };
}

function safeDocumentName(name) {
  return typeof name === "string" && /^[a-f0-9]{32}\.(pdf|png|jpg|webp)$/i.test(name) ? name : null;
}

function saveDocument(bytes, ext) {
  ensureStorageDir();
  const name = `${crypto.randomBytes(16).toString("hex")}.${ext}`;
  const filePath = path.join(STORAGE_DIR, name);
  fs.writeFileSync(filePath, bytes, { flag: "wx" });
  return { name, filePath };
}

function resolveDocumentPath(name) {
  const safe = safeDocumentName(name);
  if (!safe) return null;
  const filePath = path.join(STORAGE_DIR, safe);
  if (!filePath.startsWith(STORAGE_DIR)) return null;
  if (!fs.existsSync(filePath)) return null;
  return filePath;
}

function publicDocumentUrl(name) {
  return `/api/uploads/documents/${encodeURIComponent(name)}`;
}

function isStoredDocumentUrl(value) {
  if (typeof value !== "string") return false;
  const m = value.match(/^\/api\/uploads\/documents\/([a-f0-9]{32}\.(?:pdf|png|jpg|webp))$/i);
  return Boolean(m);
}

module.exports = {
  STORAGE_DIR,
  MAX_DOCUMENT_BYTES,
  parseDocumentDataUrl,
  saveDocument,
  resolveDocumentPath,
  publicDocumentUrl,
  isStoredDocumentUrl,
  safeDocumentName,
};
