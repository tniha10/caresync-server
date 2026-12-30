const express = require("express");
const Doctor = require("../models/Doctor");
const { verifyToken } = require("../middleware/auth");
const { DEPARTMENTS } = require("../utils/constants");
const { sendError, asyncHandler, nonEmptyString } = require("../utils/http");

const router = express.Router();

const DISCLAIMER =
  "This AI guidance is for general initial information only. It is not a medical diagnosis and does not replace advice from a qualified healthcare professional. Call your local emergency number immediately for severe or sudden symptoms.";

const EMERGENCY_KEYWORDS = [
  "chest pain",
  "can't breathe",
  "cannot breathe",
  "difficulty breathing",
  "stroke",
  "unconscious",
  "severe bleeding",
  "anaphylaxis",
  "suicidal",
  "overdose",
  "seizure",
  "paralysis",
];

const SYSTEM_PROMPT = `You are the CareSync AI Health Assistant. Your job is to offer calm, general initial health guidance and help patients choose the right department and verified specialist.

MANDATORY SAFETY RULES:
- Never diagnose a medical condition, never prescribe medication or dosages, and never give dangerous treatment instructions.
- Always make clear that your guidance is not a medical diagnosis and does not replace professional medical advice.
- If symptoms may be an emergency (chest pain, trouble breathing, stroke signs, severe bleeding, loss of consciousness, suicidal thoughts, severe allergic reaction, overdose, seizure), tell the user to seek emergency medical care immediately and do NOT advise routine appointment booking.
- Do not ask for or repeat sensitive personal data such as national ID numbers, payment details, or full medical records.
- Only suggest departments from this list: ${DEPARTMENTS.join(", ")}.
- Keep your reply under 180 words, empathetic, and written in plain language.

Return ONLY valid JSON with keys:
{ "reply": string, "suggestedDepartments": string[], "recommendedDoctorIds": string[] }`;

const rateLimit = new Map();
const WINDOW_MS = 10 * 60 * 1000;
const MAX_REQUESTS = 20;

function checkRateLimit(key) {
  const now = Date.now();
  const entry = rateLimit.get(key) || { count: 0, start: now };
  if (now - entry.start > WINDOW_MS) {
    entry.count = 0;
    entry.start = now;
  }
  entry.count += 1;
  rateLimit.set(key, entry);
  return entry.count <= MAX_REQUESTS;
}

function providerConfig() {
  if (process.env.GEMINI_API_KEY) {
    return {
      name: "gemini",
      key: process.env.GEMINI_API_KEY,
      model: process.env.GEMINI_MODEL || "gemini-2.0-flash",
    };
  }
  if (process.env.OPENAI_API_KEY) {
    return {
      name: "openai",
      key: process.env.OPENAI_API_KEY,
      model: process.env.OPENAI_MODEL || "gpt-4o-mini",
    };
  }
  return null;
}

async function callGemini(config, prompt) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.model)}:generateContent?key=${encodeURIComponent(config.key)}`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.3,
        maxOutputTokens: 800,
        responseMimeType: "application/json",
      },
    }),
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) {
    throw Object.assign(new Error(`AI provider returned ${response.status}.`), { status: 502 });
  }
  const data = await response.json();
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
  return text;
}

async function callOpenAi(config, prompt) {
  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.key}`,
    },
    body: JSON.stringify({
      model: config.model,
      temperature: 0.3,
      max_tokens: 800,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: prompt },
      ],
    }),
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) {
    throw Object.assign(new Error(`AI provider returned ${response.status}.`), { status: 502 });
  }
  const data = await response.json();
  return data?.choices?.[0]?.message?.content || "";
}

function parseAiPayload(rawText) {
  try {
    const parsed = JSON.parse(rawText);
    if (typeof parsed.reply === "string" && parsed.reply.trim()) return parsed;
  } catch {
    // Fall back to a safe plain-text reply below.
  }
  return {
    reply: typeof rawText === "string" && rawText.trim()
      ? rawText.trim().slice(0, 1200)
      : "I could not generate guidance right now. Please try again or consult a CareSync specialist.",
    suggestedDepartments: [],
    recommendedDoctorIds: [],
  };
}

function keywordDepartments(message) {
  const lower = message.toLowerCase();
  const map = [
    ["dermatology", ["skin", "rash", "acne", "eczema", "itch", "hair loss", "mole"]],
    ["cardiology", ["heart", "chest", "palpitation", "blood pressure", "cardiac"]],
    ["neurology", ["headache", "migraine", "dizziness", "numbness", "seizure", "memory"]],
    ["pediatrics", ["child", "baby", "infant", "toddler", "kid", "fever in children"]],
    ["orthopedics", ["joint", "knee", "back pain", "fracture", "bone", "sprain", "shoulder"]],
  ];
  return map.filter(([, keywords]) => keywords.some((k) => lower.includes(k))).map(([dept]) => dept);
}

router.get("/status", (_, res) => {
  const config = providerConfig();
  return res.json({ configured: Boolean(config), provider: config?.name || null });
});

router.post(
  "/chat",
  verifyToken,
  asyncHandler(async (req, res) => {
    const config = providerConfig();
    if (!config) {
      return sendError(
        res,
        503,
        "The AI Health Assistant is not configured yet. Set GEMINI_API_KEY or OPENAI_API_KEY on the server.",
        { configured: false, disclaimer: DISCLAIMER }
      );
    }

    const message = req.body?.message;
    if (!nonEmptyString(message, 1500) || message.trim().length < 3) {
      return sendError(res, 400, "Please describe your symptoms or question in at least 3 characters.");
    }

    if (!checkRateLimit(req.user.id)) {
      return sendError(res, 429, "Too many assistant requests. Please wait a few minutes and try again.");
    }

    const doctors = await Doctor.find({
      verificationStatus: "approved",
      isSuspended: false,
    })
      .sort({ ratingAverage: -1 })
      .limit(12)
      .lean();

    const doctorCatalog = doctors.map((d) => ({
      id: String(d._id),
      name: d.name,
      department: d.department,
      specialty: d.specialty,
      location: d.location,
      consultationFee: d.consultationFee,
      ratingAverage: d.ratingAverage,
    }));

    const emergency = EMERGENCY_KEYWORDS.some((keyword) => message.toLowerCase().includes(keyword));
    const prompt = `Patient message: ${message.trim()}\n\nVerified CareSync specialists available:\n${JSON.stringify(doctorCatalog, null, 2)}\n\n${emergency ? "NOTE: The message contains possible emergency keywords. Prioritize advising immediate emergency care." : ""}\nRespond with JSON only.`;

    let raw;
    try {
      raw = config.name === "gemini" ? await callGemini(config, prompt) : await callOpenAi(config, prompt);
    } catch (error) {
      return sendError(res, error.status || 502, error.message || "The AI assistant is temporarily unavailable.");
    }

    const parsed = parseAiPayload(raw);
    const suggestedDepartments = DEPARTMENTS.filter((dept) =>
      (Array.isArray(parsed.suggestedDepartments) ? parsed.suggestedDepartments : []).includes(dept)
    );
    const fallbackDepartments = suggestedDepartments.length
      ? suggestedDepartments
      : keywordDepartments(message);

    let recommendedDoctors = [];
    if (Array.isArray(parsed.recommendedDoctorIds) && parsed.recommendedDoctorIds.length) {
      recommendedDoctors = doctors
        .filter((d) => parsed.recommendedDoctorIds.includes(String(d._id)))
        .slice(0, 3)
        .map((d) => ({
          id: String(d._id),
          name: d.name,
          department: d.department,
          specialty: d.specialty,
          location: d.location,
          consultationFee: d.consultationFee,
          ratingAverage: d.ratingAverage,
        }));
    }
    if (!recommendedDoctors.length && fallbackDepartments.length) {
      recommendedDoctors = doctors
        .filter((d) => fallbackDepartments.includes(d.department))
        .slice(0, 3)
        .map((d) => ({
          id: String(d._id),
          name: d.name,
          department: d.department,
          specialty: d.specialty,
          location: d.location,
          consultationFee: d.consultationFee,
          ratingAverage: d.ratingAverage,
        }));
    }

    return res.json({
      reply: parsed.reply.trim(),
      suggestedDepartments: fallbackDepartments,
      recommendedDoctors,
      emergencyNotice: emergency
        ? "Your message mentions symptoms that may require urgent medical attention. Please contact emergency services right away."
        : null,
      disclaimer: DISCLAIMER,
      provider: config.name,
    });
  })
);

module.exports = router;
