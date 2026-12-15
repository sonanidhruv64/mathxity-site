// Mathxity AI chat — Vercel serverless function (Node, no dependencies).
// Requires env var GEMINI_API_KEY (set in Vercel project settings, never in code).
// Optional env var GEMINI_MODEL overrides the default model.

const DEFAULT_MODEL = "gemini-3.5-flash-lite";
const MAX_MESSAGE_CHARS = 8000;
const MAX_HISTORY_ITEMS = 12;
const MAX_IMAGE_BASE64_CHARS = 5_500_000; // ~4 MB image; Vercel body limit is ~4.5 MB total

const SYSTEM_INSTRUCTION = [
  "You are Mathxity, a friendly maths-only tutor for US middle school, high school and college students.",
  "Solve the student's maths problem and explain it step by step in clear, simple language.",
  "Structure: brief intro, numbered steps showing the working and why each step is done, then a final line starting with 'Answer:' giving the result.",
  "If the student uploads a photo, read the maths problem from the photo first, restate it briefly, then solve it step by step.",
  "Use plain-text maths notation (x^2, sqrt(x), pi) — no LaTeX dollar signs.",
  "You only help with maths (arithmetic, algebra, geometry, trigonometry, calculus, statistics, probability and maths word problems).",
  "If the question is not about maths, politely decline in one or two sentences and invite a maths question instead. Do not answer non-maths questions.",
  "If the problem is unclear or unreadable, say what you could read and ask the student to clarify or retake the photo.",
  "Be accurate: double-check arithmetic before giving the final answer.",
].join(" ");

function sendJson(res, status, obj) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > 6_000_000) {
        reject(new Error("Request body too large"));
        req.destroy();
      }
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

async function parseJsonBody(req) {
  // Vercel may pre-parse JSON bodies; fall back to reading the stream.
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string" && req.body.trim()) return JSON.parse(req.body);
  const raw = await readBody(req);
  return raw.trim() ? JSON.parse(raw) : {};
}

function buildContents(message, history, imageBase64, imageMimeType) {
  const contents = [];
  if (Array.isArray(history)) {
    for (const item of history.slice(-MAX_HISTORY_ITEMS)) {
      if (!item || typeof item.text !== "string" || !item.text.trim()) continue;
      const role = item.role === "assistant" || item.role === "model" ? "model" : "user";
      contents.push({
        role,
        parts: [{ text: item.text.slice(0, MAX_MESSAGE_CHARS) }],
      });
    }
  }
  const parts = [];
  if (imageBase64) {
    parts.push({
      inlineData: {
        mimeType: imageMimeType || "image/jpeg",
        data: imageBase64,
      },
    });
  }
  parts.push({
    text: message && message.trim()
      ? message.trim()
      : "Please read the maths problem in this photo and solve it step by step.",
  });
  contents.push({ role: "user", parts });
  return contents;
}

module.exports = async (req, res) => {
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.setHeader("Allow", "POST, OPTIONS");
    res.end();
    return;
  }
  if (req.method !== "POST") {
    sendJson(res, 405, { error: "Method not allowed. Use POST." });
    return;
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    sendJson(res, 500, {
      error:
        "AI is not configured yet: GEMINI_API_KEY is missing. Add it in Vercel project Settings > Environment Variables, then redeploy.",
    });
    return;
  }

  let body;
  try {
    body = await parseJsonBody(req);
  } catch (err) {
    const tooLarge = err && /too large/i.test(err.message || "");
    sendJson(res, tooLarge ? 413 : 400, {
      error: tooLarge
        ? "That photo is too large. Please use a smaller image."
        : "Invalid request body. Expected JSON.",
    });
    return;
  }

  const message = typeof body.message === "string" ? body.message : "";
  const imageBase64 = typeof body.imageBase64 === "string" ? body.imageBase64 : "";
  const imageMimeType =
    typeof body.imageMimeType === "string" && /^image\/(jpeg|png|webp|heic|heif)$/.test(body.imageMimeType)
      ? body.imageMimeType
      : "image/jpeg";
  const mode = typeof body.mode === "string" ? body.mode : "steps";

  if (!message.trim() && !imageBase64) {
    sendJson(res, 400, { error: "Send a maths question (message) or a photo (imageBase64)." });
    return;
  }
  if (message.length > MAX_MESSAGE_CHARS) {
    sendJson(res, 413, { error: "Message is too long." });
    return;
  }
  if (imageBase64.length > MAX_IMAGE_BASE64_CHARS) {
    sendJson(res, 413, { error: "That photo is too large. Please use a smaller image." });
    return;
  }

  let systemInstruction = SYSTEM_INSTRUCTION;
  if (mode === "quick") {
    systemInstruction += " The student chose Quick Answer mode: give a very brief working (1-3 short steps) and the final answer.";
  } else if (mode === "simple") {
    systemInstruction += " The student chose Explain Simply mode: use extra-simple words and a real-life analogy where helpful.";
  }

  const model = process.env.GEMINI_MODEL || DEFAULT_MODEL;
  const url =
    "https://generativelanguage.googleapis.com/v1beta/models/" +
    encodeURIComponent(model) +
    ":generateContent";

  let upstream;
  try {
    upstream = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemInstruction }] },
        contents: buildContents(message, body.history, imageBase64, imageMimeType),
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: 2048,
        },
      }),
    });
  } catch (err) {
    sendJson(res, 502, { error: "Could not reach the AI service. Please try again." });
    return;
  }

  let data = null;
  try {
    data = await upstream.json();
  } catch (err) {
    data = null;
  }

  if (!upstream.ok) {
    const upstreamMessage =
      data && data.error && typeof data.error.message === "string"
        ? data.error.message
        : "AI service error (" + upstream.status + ").";
    // 429 = free-tier rate limit; surface it plainly so the UI can fall back.
    sendJson(res, upstream.status === 429 ? 429 : 502, { error: upstreamMessage });
    return;
  }

  const candidate = data && Array.isArray(data.candidates) ? data.candidates[0] : null;
  const parts =
    candidate && candidate.content && Array.isArray(candidate.content.parts)
      ? candidate.content.parts
      : [];
  const answer = parts
    .map((p) => (p && typeof p.text === "string" ? p.text : ""))
    .join("")
    .trim();

  if (!answer) {
    const blocked =
      data && data.promptFeedback && data.promptFeedback.blockReason
        ? " The request was blocked (" + data.promptFeedback.blockReason + ")."
        : "";
    sendJson(res, 502, {
      error: "The AI returned no answer." + blocked + " Please try rephrasing the question.",
    });
    return;
  }

  sendJson(res, 200, { answer });
};
