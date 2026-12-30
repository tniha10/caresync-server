const express = require("express");
const { verifyToken } = require("../middleware/auth");
const { asyncHandler, sendError } = require("../utils/http");

const router = express.Router();
router.use(verifyToken);

// The ImgBB key stays on the server. The browser sends a base64 image only.
router.post(
  "/image",
  asyncHandler(async (req, res) => {
    const apiKey = process.env.IMGBB_API_KEY;

    if (!apiKey) {
      return sendError(res, 503, "Image upload is not configured. Please set IMGBB_API_KEY.");
    }

    const { image } = req.body;

    const match =
      typeof image === "string"
        ? image.match(/^data:image\/(png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/)
        : null;

    if (!match) {
      return sendError(res, 400, "Please choose a PNG, JPEG, WebP or GIF image.");
    }

    const base64 = match[2].replace(/\s/g, "");
    const bytes = Buffer.from(base64, "base64");

    if (bytes.length === 0) {
      return sendError(res, 400, "The image file is empty.");
    }

    if (bytes.length > 4 * 1024 * 1024) {
      return sendError(res, 400, "Image must be smaller than 4 MB.");
    }

    // Verify actual image magic bytes, not just the declared MIME prefix.
    const isPng = bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    const isGif = bytes.subarray(0, 3).toString("ascii") === "GIF";
    const isWebp =
      bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
      bytes.subarray(8, 12).toString("ascii") === "WEBP";
    if (!isPng && !isJpeg && !isGif && !isWebp) {
      return sendError(res, 400, "The uploaded file is not a valid image.");
    }

    const form = new URLSearchParams();
    form.append("key", apiKey);
    form.append("image", base64 || "");

    let response;
    try {
      response = await fetch("https://api.imgbb.com/1/upload", {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      return sendError(res, 502, "Image upload service is unavailable. Please try again.");
    }

    if (!response.ok) {
      return sendError(res, 502, "Image upload failed. Please try another image.");
    }

    const result = await response.json().catch(() => ({}));

    if (!result.success || typeof result.data?.url !== "string") {
      return sendError(res, 400, "Image upload failed. Please try another image.");
    }

    res.json({ url: result.data.url });
  })
);

module.exports = router;
