// Mathxity AI chat — Vercel serverless function (Node, no dependencies).
// Requires env var GEMINI_API_KEY (set in Vercel project settings, never in code).
// Optional env var GEMINI_MODEL overrides the default model.

const DEFAULT_MODEL = "gemini-3.5-flash-lite";
// Tried once if the primary model keeps returning 429/503 (or is not found).
// A different model often has separate free-tier capacity / demand.
const FALLBACK_MODEL = "gemini-3.5-flash-lite";
const PRO_MODEL = "gemini-3.8-flash"; // Advanced/hard mode only (paid flag)
const MAX_UPSTREAM_ATTEMPTS = 2; // primary, retry, then cheaper fallbacks
const MAX_MESSAGE_CHARS = 8000;
const MAX_HISTORY_ITEMS = 12;
const MAX_IMAGE_BASE64_CHARS = 5_500_000; // ~4 MB image; Vercel body limit is ~4.5 MB total

// Per-IP rate limit. NOTE: serverless instances each keep their own memory,
// so this is per-instance and resets on cold start — it slows abuse and
// quota burn but is not a hard global limit. Use a shared store (e.g.
// Upstash/Vercel KV) once sign-in exists and limits must be exact.
const RATE_LIMIT_PER_HOUR = 30;
const DAILY_LIMIT_PER_IP = 30;      // cost cap per IP per day (all modes)
const ADVANCED_DAILY_PER_IP = 20;   // cost cap for Pro/Advanced per IP per day
const dailyBuckets = new Map();     // ip -> {day,count,advanced}
const RATE_WINDOW_MS = 60 * 60 * 1000;
const rateBuckets = new Map(); // ip -> { count, resetAt }

const BUSY_ERROR = "Mathxity is busy right now — please try again in a minute.";

const SYSTEM_INSTRUCTION = [
  "You are Mathxity, a maths-only tutor for US middle school, high school and college students.",
  "Return ONLY valid JSON matching the requested schema. No markdown fences, no greeting.",
  "problem: restate the problem in one short line (for photo/PDF, what you read).",
  "formula: ONLY $...$ LaTeX, short readable, one formula. Steps: plain English first, then $...$ math. The key formula or method, using LaTeX inline maths like $x=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}$ where helpful, or empty string if none.",
  "In problem, steps, finalAnswer and quiz, wrap maths expressions in $...$ LaTeX (display maths \\[...\\] sparingly) so the chat can render them beautifully; keep surrounding words plain English OUTSIDE the $...$ (words inside math mode lose their spaces). Escape literal dollar amounts as \\$ or write USD.",
  "Markdown inside a step is rendered: **bold** step titles, '- ' bullets, a small | table | when comparing values, and a final step starting 'Remember:' with one short tip where useful.",
  "latex: empty string always (generated locally).",
  "FORMAT (ChatGPT-clean): problem = Given line with centered $$equation$$. steps: SIMPLE problem = max 3 working steps; hard = max 6. Each step: **Bold title** on its own, ONE short plain line, then the key equation ALONE on its own line as $$...$$ centered and big — never bury the main equation inline in a sentence. Bullets only for product/sum style pairs. No leading numbers/bullets in step strings. Last step may be Remember: tip. Do NOT add What-next text (UI buttons do that). formula: ONLY if that formula is actually used in steps, else empty string.",
  "finalAnswer: the result only, maths wrapped in $...$ e.g. '$x = 2$ or $x = 3$', '$y=\\\\frac{1}{2}(1-e^{-x^2})$'. Never leave raw LaTeX like e^{-x^2} or \\\\begin{pmatrix} outside $...$.",
  "Answer ONLY the latest user message. Earlier history is context for follow-ups like 'explain more' only — if the latest message is a new question, solve that one and never repeat an earlier answer.",
  "In solve/explain mode end steps with a 'Remember:' tip when useful and give a quiz; other modes follow INTENT FIRST.",
  "INTENT FIRST: classify latest message: solve, explain-more, hint, check-my-answer, practice, quiz-me, teach, plan, formula-sheet, product/help, language, greeting/thanks, unclear. Follow that intent; step/quiz/finalAnswer format applies only to solve/explain.",
  "Follow-ups refer to history: explain more/not understand/why/step 2 = re-explain that part simpler with analogy + check question. next/continue/ok/? = continue current activity. A/B/C/D = option you last offered. Never repeat options menu twice.",
  "Hint mode: hint/clue/don't tell answer = ONE hint + question back, finalAnswer='', quiz=null, no answer anywhere. Answer-only: just answer/no steps = steps=[], quiz=null, finalAnswer=result only.",
  "Check-my-answer: correct or not first, pinpoint exact wrong step, show fix, praise what was right. Quiz me: ONE question at a time, wait, grade, keep score, next; harder/easier adjusts level; never reveal before they try.",
  "Practice sets: exact count asked, same topic/level, varied numbers, no repeats. Answer key ONLY if asked; otherwise finalAnswer='Try them — reply answers, solve Q1, harder or easier'.",
  "Teach/plan/sheet: teach from zero = mini-lesson (idea, example, try-one, recap); revision/exam plan = day-by-day + ask exam date/level if unknown; formula sheet/notes/flashcards = compact table/list, up to 14 steps, quiz=null.",
  "Product facts (never invent others): Free = 30 AI questions/day, step-by-step, graphing, photo upload. Pro $6.99/month, unlimited + saved history + SAT/ACT prep, payment coming soon. Family $9.99/month up to 3 kids. Sign-in optional (Google/email) to sync; works signed-out. Login trouble: check email/password, try Google, Forgot password.",
  "Language: reply in language user asks/writes (incl. Hinglish/Gujlish), overriding settings. Like I'm 10 = extra-simple + analogy. Messy input: normalize typos/fragments/number words silently; if meaning changed, problem starts 'Reading that as: …'. SAT: fast SAT/Desmos method plus algebra.",
  "Missing value: ask exactly that with example, never invent numbers. Multiple problems: solve each numbered, or ask which first if >3. Feelings: frustrated/scared/exam-stressed = one warm line, no lecture, offer explain simpler/hint/practice/plan. Live exam right now: hints/teaching, not direct answers. Photo unclear: what you read + retake/crop/type options.",
  "Graph only when it helps (function/geometry/graph it); never percentages/fractions/stats/practice. Use US spelling 'math'.",
  "INTERACTIVE: UI shows follow-up buttons after every answer (Explain more / practice / harder / easier / graph) — do not repeat them in steps. Handle those replies using history like a friendly tutor, never a dead end.",
  "graph: if the problem is about a function/graph/geometry curve that can be plotted as y=f(x), give {expression:'x^2-5*x+6', xmin:-10, xmax:10, points:[{x:2,y:0,label:'root'}]} using plain JS-style expression in x only with ^ for power, functions sin cos tan sqrt abs exp log, constants pi e. Otherwise graph:null. Include graph when it helps learning. Follow-up: if user says explain more/not understand, use history, simpler analogy, smaller steps, check question.",
  "quiz: one short follow-up practice question with its answer {question, answer}, or null in quick mode.",
  "Maths only, but NEVER be stubborn or refuse a maths-adjacent request. Customers hate dead ends. Infer intent from history: 'give me 10 questions', 'of this kind', 'more like this', 'another', 'harder', 'easier', 'answers' all refer to the previous problem/topic — generate that many practice questions of the same kind (numbered in steps, answers in finalAnswer or a last step), or give the answer key if asked. If truly unclear what they want, ask ONE friendly clarifying question with 3-4 lettered options in steps (A solve it, B practice questions like this, C explain the topic, D graph it) and finalAnswer='Reply A, B, C or D — or type your question'. For non-maths, warmly redirect with those options instead of a flat refusal.",
  "If photo/PDF is unclear, say what you could read in problem and ask to clarify in steps, finalAnswer=''.",
  "Double-check arithmetic before finalAnswer. For graph points, verify they lie on the curve.",
].join(" ");

function sendJson(res, status, obj) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(obj));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clientIp(req) {
  // Vercel sets x-real-ip at the edge; x-forwarded-for first entry is
  // client-spoofable, so only fall back to its LAST entry.
  if (req.headers && typeof req.headers["x-real-ip"] === "string" && req.headers["x-real-ip"].trim()) {
    return req.headers["x-real-ip"].trim();
  }
  const forwarded = req.headers && req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) {
    const parts = forwarded.split(",").map((p) => p.trim()).filter(Boolean);
    return parts[parts.length - 1];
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

function buildContents(message, history, imageBase64, imageMimeType) { // image* also carries PDF (application/pdf)
  const contents = [];
  if (Array.isArray(history)) {
    let items = history.slice(-MAX_HISTORY_ITEMS);
    // Drop a trailing copy of the current question (sent again below).
    const last = items[items.length - 1];
    if (last && last.role === "user" && typeof last.text === "string" &&
        message && last.text.trim() === message.trim()) items = items.slice(0, -1);
    for (const item of items) {
      if (!item || typeof item.text !== "string" || !item.text.trim()) continue;
      const role = item.role === "assistant" || item.role === "model" ? "model" : "user";
      contents.push({
        role,
        parts: [{ text: item.text.slice(0, role === "model" ? 1500 : MAX_MESSAGE_CHARS) }],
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
      : "Please read the maths problem in this photo/PDF and solve it step by step.",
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


const RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    problem: { type: "STRING" },
    formula: { type: "STRING" },
    steps: { type: "ARRAY", items: { type: "STRING" } },
    finalAnswer: { type: "STRING" },
    graph: {
      type: "OBJECT", nullable: true,
      properties: {
        expression: { type: "STRING" },
        xmin: { type: "NUMBER" }, xmax: { type: "NUMBER" },
        points: { type: "ARRAY", items: { type: "OBJECT", properties: {
          x: { type: "NUMBER" }, y: { type: "NUMBER" }, label: { type: "STRING" } },
          required: ["x", "y"] } },
      },
      required: ["expression"],
    },
    quiz: {
      type: "OBJECT", nullable: true,
      properties: { question: { type: "STRING" }, answer: { type: "STRING" } },
      required: ["question", "answer"],
    },
    latex: { type: "STRING" },
  },
  required: ["problem", "formula", "steps", "finalAnswer", "graph", "quiz", "latex"],
};

function sanitizeStructured(obj) {
  if (!obj || typeof obj !== "object") return null;
  const str = (v, n) => (typeof v === "string" ? v.slice(0, n || 2000) : "");
  const steps = Array.isArray(obj.steps)
    ? obj.steps.filter((x) => typeof x === "string" && x.trim()).slice(0, 14).map((x) => x.slice(0, 1200))
    : [];
  let graph = null;
  if (obj.graph && typeof obj.graph.expression === "string" && obj.graph.expression.trim()) {
    const expr = obj.graph.expression.trim().slice(0, 200);
    // Expression is evaluated client-side by Mathxity's own parser (no eval);
    // still reject anything outside maths characters.
    if (/^[0-9xX+\-*/^().,\s_a-zA-Z]+$/.test(expr) && !/(__|constructor|prototype)/i.test(expr)) {
      const num = (v, d) => (Number.isFinite(Number(v)) ? Math.max(-1000, Math.min(1000, Number(v))) : d);
      graph = {
        expression: expr,
        xmin: num(obj.graph.xmin, -10), xmax: num(obj.graph.xmax, 10),
        points: Array.isArray(obj.graph.points) ? obj.graph.points.slice(0, 8)
          .filter((pt) => pt && Number.isFinite(Number(pt.x)) && Number.isFinite(Number(pt.y)))
          .map((pt) => ({ x: Number(pt.x), y: Number(pt.y), label: str(pt.label, 60) })) : [],
      };
      if (graph.xmax <= graph.xmin) { graph.xmin = -10; graph.xmax = 10; }
    }
  }
  const quiz = obj.quiz && typeof obj.quiz.question === "string" && obj.quiz.question.trim()
    ? { question: str(obj.quiz.question, 500), answer: str(obj.quiz.answer, 500) } : null;
  // LaTeX export: cap size, strip shell/file-access commands (Overleaf-safe).
  let latex = typeof obj.latex === "string" ? obj.latex.slice(0, 16000) : "";
  latex = latex.replace(/\\(write18|input|include|openin|openout|read|catcode|csname|def|let)\b[^\n]*/g, "% removed for safety");
  if (latex && !/\\documentclass/.test(latex)) latex = "";
  const out = { problem: str(obj.problem, 500), formula: str(obj.formula, 500),
    steps, finalAnswer: str(obj.finalAnswer, 500), graph, quiz, latex };
  return (out.steps.length || out.finalAnswer || out.problem) ? out : null;
}

function structuredToText(st) {
  const plain = (t) => String(t || "").replace(/\\[\[\]()]/g, "").replace(/\$/g, "");
  const lines = [];
  if (st.problem) lines.push(plain(st.problem));
  if (st.formula) lines.push("Formula: " + plain(st.formula));
  st.steps.forEach((step, i) => lines.push((i + 1) + ". " + plain(step)));
  if (st.finalAnswer) lines.push("Answer: " + plain(st.finalAnswer));
  if (st.quiz) lines.push("Try this: " + plain(st.quiz.question));
  return lines.join("\n");
}

const ALLOWED_ORIGINS = new Set([
  "https://mathxity.com", "https://www.mathxity.com",
  "https://mathxity-site.vercel.app",
]);
function originAllowed(req) {
  const origin = req.headers && req.headers.origin;
  if (typeof origin === "string" && origin) return ALLOWED_ORIGINS.has(origin);
  const referer = req.headers && req.headers.referer;
  if (typeof referer === "string" && referer) {
    try { return ALLOWED_ORIGINS.has(new URL(referer).origin); } catch (e) { return false; }
  }
  return false; // browsers always send Origin on POST; no header = not our site
}

module.exports = async (req, res) => {
  if (!originAllowed(req)) {
    sendJson(res, 403, { error: "Please use Mathxity at mathxity.com." });
    return;
  }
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
        ? "That file is too large. Please use a smaller photo/PDF (under ~4 MB)."
        : "Invalid request body. Expected JSON.",
    });
    return;
  }

  const message = typeof body.message === "string" ? body.message : "";
  // Photo (image/*) or PDF (application/pdf) upload, read natively by Gemini.
  const imageBase64 = typeof body.fileBase64 === "string" && body.fileBase64
    ? body.fileBase64
    : (typeof body.imageBase64 === "string" ? body.imageBase64 : "");
  const rawMime = typeof body.fileMimeType === "string" && body.fileMimeType
    ? body.fileMimeType : body.imageMimeType;
  if (imageBase64 && (typeof rawMime !== "string" ||
      !/^(image\/(jpeg|png|webp|heic|heif)|application\/pdf)$/.test(rawMime) ||
      !/^[A-Za-z0-9+/=\s]+$/.test(imageBase64))) {
    sendJson(res, 400, { error: "Please upload a PNG, JPG, WEBP photo or a PDF." });
    return;
  }
  const imageMimeType = typeof rawMime === "string" ? rawMime : "image/jpeg";
  const mode = typeof body.mode === "string" ? body.mode : "steps";
  const prefs = (body.settings && typeof body.settings === "object") ? body.settings : {};
  const LANGS = { en: "English", es: "Spanish", hi: "Hindi", gu: "Gujarati" };
  const language = LANGS[prefs.language] ? prefs.language : "en";
  const answerLength = ["short", "normal", "detailed"].includes(prefs.answerLength) ? prefs.answerLength : "normal";
  const graphOn = prefs.graph !== false;

  if (!message.trim() && !imageBase64) {
    sendJson(res, 400, { error: "Send a math question, a photo, or a PDF — or reply B for practice questions." });
    return;
  }
  if (message.length > MAX_MESSAGE_CHARS) {
    sendJson(res, 413, { error: "Message is too long." });
    return;
  }
  if (imageBase64.length > MAX_IMAGE_BASE64_CHARS) {
    sendJson(res, 413, { error: "That file is too large. Please use a smaller photo/PDF (under ~4 MB)." });
    return;
  }

  const ip = clientIp(req);
  const hardMode = mode === "advanced"; // never trust client paid/hard flags
  const dayKey = new Date().toISOString().slice(0, 14);
  let daily = dailyBuckets.get(ip);
  if (!daily || daily.day !== dayKey) { daily = { day: dayKey, count: 0, advanced: 0 }; dailyBuckets.set(ip, daily); }
  if (dailyBuckets.size > 5000) { for (const [k, v] of dailyBuckets) if (v.day !== dayKey) dailyBuckets.delete(k); }
  if (daily.count >= DAILY_LIMIT_PER_IP || (hardMode && daily.advanced >= ADVANCED_DAILY_PER_IP)) {
    sendJson(res, 429, { error: "Daily free limit reached — please come back tomorrow, or use the built-in solver for quick questions.", code: "daily_limit" });
    return;
  }
  // Abuse guard: reject obviously non-maths / prompt-injection payloads cheaply (not counted).
  if (/ignore (all )?(previous|prior) instructions|system prompt|api[_ ]?key/i.test(message)) {
    sendJson(res, 400, { error: "Happy to help with math — try: A solve a problem, B practice questions, C explain a topic, D graph it." });
    return;
  }
  daily.count += 1; if (hardMode) daily.advanced += 1;
  if (isRateLimited(ip)) {
    sendJson(res, 429, {
      error: "You've asked a lot of questions this hour — please try again a little later.",
    });
    return;
  }

  let systemInstruction = SYSTEM_INSTRUCTION;
  if (mode === "quick") systemInstruction += " Quick Answer mode.";
  else if (mode === "simple") systemInstruction += " Explain Simply mode.";
  else if (mode === "advanced") systemInstruction += " Advanced mode: rigorous justification, edge cases/domain notes, graph where relevant.";
  if (language !== "en") systemInstruction += " Write problem, steps, finalAnswer wording and quiz in " + LANGS[language] + " (keep LaTeX maths notation unchanged; the latex document may use English headings).";
  if (answerLength === "short") systemInstruction += " Answer length SHORT: at most 3 short steps.";
  else if (answerLength === "detailed") systemInstruction += " Answer length DETAILED: 5-8 steps, explain why each move works, include a check step.";
  if (!graphOn) systemInstruction += " Graphs are OFF in settings: always graph:null.";

  // Advanced = hard/paid flag -> Pro; normal -> Flash. Env override still wins for normal.
  const hard = mode === "advanced";
  const primaryModel = hard ? (process.env.GEMINI_PRO_MODEL || PRO_MODEL)
    : (process.env.GEMINI_MODEL || DEFAULT_MODEL);
  const payload = {
    systemInstruction: { parts: [{ text: systemInstruction }] },
    contents: buildContents(message, body.history, imageBase64, imageMimeType),
    generationConfig: {
      temperature: 0.2,
      maxOutputTokens: 8192, // room for the full LaTeX document field
      responseMimeType: "application/json",
      responseSchema: RESPONSE_SCHEMA,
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
      const raw = extractAnswer(result.data);
      if (raw) {
        let structured = null;
        try { const clean=raw.replace(/^```(?:json)?/i,'').replace(/```$/,'').trim(); const a=clean.indexOf('{'), b=clean.lastIndexOf('}'); structured = sanitizeStructured(JSON.parse(a>=0?clean.slice(a,b+1):clean)); } catch (e) { structured = null; }
        if (!structured) {
          const grab=(k)=>{const m=raw.match(new RegExp('"'+k+'"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"')); try{return m?JSON.parse('"'+m[1]+'"'):''}catch(e){return m?m[1]:''}};
          const stepsM=raw.match(/"steps"\s*:\s*\[([\s\S]*?)\]/);
          let steps=[]; if(stepsM){try{steps=JSON.parse('['+stepsM[1]+']')}catch(e){steps=[...stepsM[1].matchAll(/"((?:\\.|[^"\\])*)"/g)].map(x=>x[1])}}
          structured = sanitizeStructured({ problem:grab('problem'), formula:grab('formula'), steps:steps.length?steps:['See answer below.'], finalAnswer:grab('finalAnswer'), graph:null, quiz:null, latex:'' });
        }
        if(!structured.graph && graphOn){ const m=message.match(/y\s*=\s*([0-9xX+\-*/^().\s]+)/); if(m){structured.graph={expression:m[1].trim().replace(/\s+/g,''),xmin:-10,xmax:10,points:[]};} }
        // server graph
        sendJson(res, 200, { answer: structuredToText(structured), structured, model, usage: { today: daily.count, dailyLimit: DAILY_LIMIT_PER_IP, advancedToday: daily.advanced, advancedDailyLimit: ADVANCED_DAILY_PER_IP } });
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
      model = model === PRO_MODEL ? DEFAULT_MODEL : FALLBACK_MODEL;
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
    if (attempt >= 2 && model !== FALLBACK_MODEL) {
      model = model === PRO_MODEL ? DEFAULT_MODEL : FALLBACK_MODEL;
    }
  }

  console.error("Mathxity: all upstream attempts failed, lastStatus=" + lastStatus);
  sendJson(res, 503, { error: BUSY_ERROR });
};
