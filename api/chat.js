// Mathxity AI chat — Vercel serverless function (Node, no dependencies).
// Requires env var GEMINI_API_KEY (set in Vercel project settings, never in code).
// Optional env var GEMINI_MODEL overrides the default model.

const DEFAULT_MODEL = "gemini-3.5-flash-lite";
// Tried once if the primary model keeps returning 429/503 (or is not found).
// A different model often has separate free-tier capacity / demand.
const FALLBACK_MODEL = "gemini-flash-lite-latest";
const MAX_UPSTREAM_ATTEMPTS = 3; // total, including the fallback-model attempt
const MAX_MESSAGE_CHARS = 8000;
const MAX_HISTORY_ITEMS = 12;
const MAX_IMAGE_BASE64_CHARS = 5_500_000; // ~4 MB image; Vercel body limit is ~4.5 MB total

// Per-IP rate limit. NOTE: serverless instances each keep their own memory,
// so this is per-instance and resets on cold start — it slows abuse and
// quota burn but is not a hard global limit. Use a shared store (e.g.
// Upstash/Vercel KV) once sign-in exists and limits must be exact.
const RATE_LIMIT_PER_HOUR = 30;
const RATE_WINDOW_MS = 60 * 60 * 1000;
const rateBuckets = new Map(); // ip -> { count, resetAt }

const BUSY_ERROR = "Mathxity is busy right now — please try again in a minute.";

const SYSTEM_INSTRUCTION = [
  "You are Mathxity, a maths-only tutor for US middle school, high school and college students.",
  "No greeting or intro. Go straight to numbered steps showing the working and why, then a final line starting with 'Answer:' giving the result. Keep it concise.",
  "For a photo, restate the problem in one short line, then solve it the same way.",
  "Use plain-text maths notation (x^2, sqrt(x), pi) — no LaTeX dollar signs.",
  "Only help with maths (arithmetic, algebra, geometry, trigonometry, calculus, statistics, probability, maths word problems).",
  "If the question is not about maths, politely decline in one or two sentences and invite a maths question instead. Do not answer non-maths questions.",
  "If the problem is unclear or unreadable, say what you could read and ask the student to clarify or retake the photo.",
  "Double-check arithmetic before the final answer.",
].join(" ");

function sendJson(res, status, obj) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(obj));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clientIp(req) {
  const forwarded = req.headers && req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) {
    return forwarded.split(",")[0].trim();
  }
  if (req.headers && typeof req.headers["x-real-ip"] === "string") {
    return req.headers["x-real-ip"];
  }
  return (req.socket && req.socket.remoteAddress) || "unknown";
}

// Returns true if this IP is over the limit (request should be rejected).
function isRateLimited(ip) {
  const now = Date.now();
  // Opportunistic cleanup so the map cannot grow without bound.
  if (rateBuckets.size > 5000) {
    for (const [key, bucket] of rateBuckets) {
      if (bucket.resetAt <= now) rateBuckets.delete(key);
    }
  }
  let bucket = rateBuckets.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + RATE_WINDOW_MS };
    rateBuckets.set(ip, bucket);
  }
  bucket.count += 1;
  return bucket.count > RATE_LIMIT_PER_HOUR;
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

function isRetryableStatus(status) {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

// One upstream call. Returns { ok, status, data, retryAfterMs }.
// Never throws for HTTP errors; network errors return status 0.
async function callGemini(apiKey, model, payload) {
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
      body: JSON.stringify(payload),
    });
  } catch (err) {
    console.error("Mathxity upstream network error, model=" + model);
    return { ok: false, status: 0, data: null, retryAfterMs: 0 };
  }

  let data = null;
  try {
    data = await upstream.json();
  } catch (err) {
    data = null;
  }

  let retryAfterMs = 0;
  const retryAfter = upstream.headers && upstream.headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds > 0) retryAfterMs = seconds * 1000;
  }

  if (!upstream.ok) {
    // Log status/model server-side only; upstream wording (quota, billing,
    // Google URLs) must never reach the user.
    console.error("Mathxity upstream error status=" + upstream.status + " model=" + model);
  }
  return { ok: upstream.ok, status: upstream.status, data, retryAfterMs };
}

function extractAnswer(data) {
  const candidate = data && Array.isArray(data.candidates) ? data.candidates[0] : null;
  const parts =
    candidate && candidate.content && Array.isArray(candidate.content.parts)
      ? candidate.content.parts
      : [];
  return parts
    .map((p) => (p && typeof p.text === "string" ? p.text : ""))
    .join("")
    .trim();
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
    console.error("Mathxity: GEMINI_API_KEY is not configured");
    sendJson(res, 503, { error: BUSY_ERROR });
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

  if (isRateLimited(clientIp(req))) {
    sendJson(res, 429, {
      error: "You've asked a lot of questions this hour — please try again a little later.",
    });
    return;
  }

  let systemInstruction = SYSTEM_INSTRUCTION;
  if (mode === "quick") {
    systemInstruction += " Quick Answer mode: 1-3 short steps, then the final answer.";
  } else if (mode === "simple") {
    systemInstruction += " Explain Simply mode: extra-simple words and a real-life analogy where helpful.";
  }

  const primaryModel = process.env.GEMINI_MODEL || DEFAULT_MODEL;
  const payload = {
    systemInstruction: { parts: [{ text: systemInstruction }] },
    contents: buildContents(message, body.history, imageBase64, imageMimeType),
    generationConfig: {
      temperature: 0.2,
      maxOutputTokens: 2048,
    },
  };

  // Attempt plan (max 3 upstream calls): primary, primary again after
  // backoff, then the fallback model. A 404 (model unavailable) skips
  // straight to the fallback. Other 4xx (bad request) fail fast.
  let model = primaryModel;
  let lastStatus = 0;
  for (let attempt = 1; attempt <= MAX_UPSTREAM_ATTEMPTS; attempt++) {
    const result = await callGemini(apiKey, model, payload);
    lastStatus = result.status;

    if (result.ok) {
      const answer = extractAnswer(result.data);
      if (answer) {
        sendJson(res, 200, { answer });
        return;
      }
      const blocked =
        result.data && result.data.promptFeedback && result.data.promptFeedback.blockReason;
      if (blocked) {
        sendJson(res, 400, {
          error: "That question couldn't be processed. Please try rephrasing it as a maths problem.",
        });
        return;
      }
      // Empty answer with no block reason: treat like a transient failure.
      if (attempt === MAX_UPSTREAM_ATTEMPTS) break;
    } else if (result.status === 404 && model !== FALLBACK_MODEL) {
      model = FALLBACK_MODEL;
      continue;
    } else if (!isRetryableStatus(result.status) && result.status !== 0) {
      break;
    } else if (attempt === MAX_UPSTREAM_ATTEMPTS) {
      break;
    }

    // Backoff before the next attempt: ~0.6s, then ~1.5s (plus jitter),
    // honouring a short Retry-After but capped so we stay well inside
    // the serverless time limit. Last attempt uses the fallback model.
    const baseDelay = attempt === 1 ? 600 : 1500;
    const delay = Math.min(Math.max(baseDelay, result.retryAfterMs || 0), 2500);
    await sleep(delay + Math.floor(Math.random() * 250));
    if (attempt === MAX_UPSTREAM_ATTEMPTS - 1 && model !== FALLBACK_MODEL) {
      model = FALLBACK_MODEL;
    }
  }

  console.error("Mathxity: all upstream attempts failed, lastStatus=" + lastStatus);
  sendJson(res, 503, { error: BUSY_ERROR });
};
