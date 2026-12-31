
const express = require("express");
const fs = require("fs");
const path = require("path");

const User = require("../models/User");
const Doctor = require("../models/Doctor");

const { verifyToken, requireRole } = require("../middleware/auth");
const { asyncHandler, sendError } = require("../utils/http");

const {
  parseDocumentDataUrl,
  saveDocument,
  resolveDocumentPath,
  publicDocumentUrl,
  safeDocumentName,
} = require("../utils/documentStorage");

const router = express.Router();

router.use(verifyToken);

const IMAGE_TYPES = {
  png: { mime: "image/png" },
  jpeg: { mime: "image/jpeg" },
  jpg: { mime: "image/jpeg" },
  webp: { mime: "image/webp" },
  gif: { mime: "image/gif" },
};

function sniffImage(bytes) {
  const isPng =
    bytes.length >= 8 &&
    bytes
      .subarray(0, 8)
      .equals(
        Buffer.from([
          0x89, 0x50, 0x4e, 0x47,
          0x0d, 0x0a, 0x1a, 0x0a,
        ])
      );

  const isJpeg =
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff;

  const isGif =
    bytes.length >= 3 &&
    bytes.subarray(0, 3).toString("ascii") === "GIF";

  const isWebp =
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP";

  return isPng || isJpeg || isGif || isWebp;
}

async function uploadImageToImgbb({ dataUrl, maxBytes, apiKey }) {
  const match =
    typeof dataUrl === "string"
      ? dataUrl.match(
          /^data:image\/(png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/
        )
      : null;

  if (!match) {
    return {
      error: "Please choose a PNG, JPEG, WebP or GIF image.",
    };
  }

  const base64 = match[2].replace(/\s/g, "");
  const bytes = Buffer.from(base64, "base64");

  if (bytes.length === 0) {
    return { error: "The image file is empty." };
  }

  if (bytes.length > maxBytes) {
    return {
      error: `Image must be smaller than ${Math.round(
        maxBytes / (1024 * 1024)
      )} MB.`,
    };
  }

  if (!sniffImage(bytes)) {
    return {
      error: "The uploaded file is not a valid image.",
    };
  }

  const form = new URLSearchParams();
  form.append("key", apiKey);
  form.append("image", base64);

  let response;

  try {
    response = await fetch("https://api.imgbb.com/1/upload", {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    return {
      error: "Image upload service is unavailable. Please try again.",
      status: 502,
    };
  }

  if (!response.ok) {
    return {
      error: "Image upload failed. Please try another image.",
      status: 502,
    };
  }

  const result = await response.json().catch(() => ({}));

  if (!result.success || typeof result.data?.url !== "string") {
    return {
      error: "Image upload failed. Please try another image.",
      status: 400,
    };
  }

  return { url: result.data.url };
}

// The ImgBB key stays on the server.
// The browser sends a base64 image only.
router.post(
  "/image",
  asyncHandler(async (req, res) => {
    const apiKey = process.env.IMGBB_API_KEY;

    if (!apiKey) {
      return sendError(
        res,
        503,
        "Image upload is not configured. Please set IMGBB_API_KEY."
      );
    }

    const result = await uploadImageToImgbb({
      dataUrl: req.body?.image,
      maxBytes: 4 * 1024 * 1024,
      apiKey,
    });

    if (result.error) {
      return sendError(
        res,
        result.status || 400,
        result.error
      );
    }

    return res.json({ url: result.url });
  })
);

// Upload a private doctor verification document.
//
// Operators can upload their own documents.
// The generated filename is recorded against their user account
// so they can access it later.
router.post(
  "/document",
  requireRole("operator", "admin"),
  asyncHandler(async (req, res) => {
    const dataUrl = req.body?.document;

    if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:")) {
      return sendError(
        res,
        400,
        "Please upload a PDF, PNG, JPG, or WebP document."
      );
    }

    const parsed = parseDocumentDataUrl(dataUrl);

    if (parsed.error) {
      return sendError(res, 400, parsed.error);
    }

    // Sanitize the original filename before returning it.
    const requestedName =
      typeof req.body?.filename === "string"
        ? req.body.filename
        : "";

    const safeBaseName =
      requestedName
        .replace(/[^a-zA-Z0-9._-]/g, "_")
        .slice(0, 120) ||
      `document.${parsed.ext}`;

    let stored;

    try {
      stored = saveDocument(parsed.bytes, parsed.ext);

      // Save document ownership for operators.
      // This allows an operator to preview their uploaded document
      // even before submitting their doctor application.
      if (req.user.role === "operator") {
        const updateResult = await User.updateOne(
          { _id: req.user.id },
          {
            $addToSet: {
              uploadedDocumentNames: stored.name,
            },
          }
        );

        if (updateResult.matchedCount === 0) {
          throw new Error("Operator account was not found.");
        }
      }
    } catch (error) {
      // Remove the uploaded file if ownership could not be recorded.
      if (stored?.filePath && fs.existsSync(stored.filePath)) {
        try {
          fs.unlinkSync(stored.filePath);
        } catch (cleanupError) {
          console.error(
            "Document cleanup failed:",
            cleanupError.message
          );
        }
      }

      console.error("Document storage failed:", error.message);

      return sendError(
        res,
        500,
        "Unable to store the document. Please try again."
      );
    }

    return res.status(201).json({
      url: publicDocumentUrl(stored.name),
      kind: parsed.kind === "pdf" ? "pdf" : "image",
      name: safeBaseName,
      size: parsed.bytes.length,
    });
  })
);

// Check whether a document belongs to the authenticated operator.
async function operatorOwnsDocument(userId, name) {
  // First check the document ownership recorded during upload.
  const user = await User.findById(userId)
    .select("uploadedDocumentNames")
    .lean();

  const uploadedDocuments = user?.uploadedDocumentNames || [];

  if (uploadedDocuments.includes(name)) {
    return true;
  }

  // Backward compatibility:
  // Allow access to older documents already linked to this
  // operator's own doctor application.
  const documentUrl = publicDocumentUrl(name);

  const doctor = await Doctor.findOne({
    userId,
    $or: [
      { licenseDocumentUrl: documentUrl },
      { certificateUrls: documentUrl },
    ],
  }).lean();

  return Boolean(doctor);
}

// Authenticated private document access.
//
// Admins can review all verification documents.
// Operators can only access documents belonging to their account.
router.get(
  "/documents/:name",
  requireRole("admin", "operator"),
  asyncHandler(async (req, res) => {
    const name = safeDocumentName(req.params.name);

    if (!name) {
      return sendError(res, 400, "Invalid document reference.");
    }

    // Check ownership before locating or sending the file.
    if (req.user.role === "operator") {
      const hasAccess = await operatorOwnsDocument(
        req.user.id,
        name
      );

      if (!hasAccess) {
        return sendError(
          res,
          403,
          "You do not have permission to access this document."
        );
      }
    }

    const filePath = resolveDocumentPath(name);

    if (!filePath) {
      return sendError(res, 404, "Document not found.");
    }

    const ext = path.extname(name).toLowerCase();

    const contentType =
      ext === ".pdf"
        ? "application/pdf"
        : ext === ".png"
          ? "image/png"
          : ext === ".webp"
            ? "image/webp"
            : "image/jpeg";

    res.setHeader("Content-Type", contentType);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");

    // Display PDFs and images inline.
    res.setHeader(
      "Content-Disposition",
      `inline; filename="${name}"`
    );

    const stream = fs.createReadStream(filePath);

    stream.on("error", () => {
      if (!res.headersSent) {
        sendError(res, 404, "Document not found.");
      } else {
        res.destroy();
      }
    });

    return stream.pipe(res);
  })
);

module.exports = router;
