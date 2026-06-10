// Visita — plataforma de agentes AI inmobiliarios (UPSIDE)
// Express single-service: static frontend + JSON storage + Gemini chat grounded
// exclusivamente en el inventario que cada inmobiliaria carga.
import express from "express";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const DB_PATH = path.join(DATA_DIR, "db.json");
const GEMINI_KEY = process.env.GEMINI_API_KEY || "";
const LLM_MODEL = process.env.LLM_MODEL || "gemini-3.5-flash";
const ADMIN_KEY = process.env.ADMIN_KEY || "";
const COMMIT_SHA = process.env.COMMIT_SHA || null;
const GOOGLE_BASE = "https://generativelanguage.googleapis.com/v1beta";
// Fallback de LLM: si Gemini agota su cuota (free tier 429), caemos a DeepSeek
// (OpenAI-compatible, barato) para que el demo no se caiga. Mismo patrón que
// upside-core (multi-provider).
const DEEPSEEK_KEY = process.env.DEEPSEEK_API_KEY || "";
const DEEPSEEK_URL = "https://api.deepseek.com/v1/chat/completions";
const DEEPSEEK_MODEL = process.env.DEEPSEEK_MODEL || "deepseek-chat";
const LEAD_WEBHOOK_URL = process.env.LEAD_WEBHOOK_URL || ""; // relay opcional n8n/Telegram
const MAX_AGENTS = Number(process.env.MAX_AGENTS || 5000);
const MAX_LEADS = Number(process.env.MAX_LEADS || 20000);
const DAILY_AGENT_CAP = Number(process.env.DAILY_AGENT_CAP || 200);
const RESERVED_PREFIXES = ["casa-valle", "casavalle", "upside", "visita", "admin", "api", "soporte", "support"];
const HONEST_LINE =
  "Prefiero no darte un dato que no tengo confirmado. Para precios o detalles exactos lo verifica un asesor del equipo. ¿Te late que te contacten? Déjame tu nombre y WhatsApp.";

// ── Storage (JSON file, atomic writes) ──────────────────────────────────
let db = { agents: {}, leads: [], stats: { chatCallsTotal: 0 } };
function loadDb() {
  try {
    db = JSON.parse(fs.readFileSync(DB_PATH, "utf8"));
    if (!db.agents) db.agents = {};
    if (!db.leads) db.leads = [];
    if (!db.stats) db.stats = { chatCallsTotal: 0 };
  } catch {
    /* primera corrida: archivo no existe */
  }
}
let saveTimer = null;
function saveDb() {
  // debounce 200ms para ráfagas; escritura atómica (tmp + rename)
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = DB_PATH + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(db, null, 1));
      fs.renameSync(tmp, DB_PATH);
    } catch (e) {
      console.error("saveDb failed:", e.message);
    }
  }, 200);
}

// ── Seed: Casa Valle = agente #1 de la plataforma (datos públicos) ──────
const SEED_AGENTS = [
  {
    slug: "casa-valle",
    name: "Casa Valle",
    seeded: true,
    createdAt: "2026-06-10T00:00:00.000Z",
    properties: [
      {
        titulo: "Vista Antigua — departamento en renta",
        operacion: "renta",
        precio: "$30,000 MXN/mes",
        ubicacion: "Bosque Esmeralda, Zona Esmeralda, Atizapán (Edo. de México)",
        detalles:
          "Departamento con 4 baños, terraza en sala-comedor y balcón en la recámara principal. Sin jardín privado.",
      },
      {
        titulo: "Casa Edimburgo 16 — casa en venta",
        operacion: "venta",
        precio: "$17,000,000 MXN",
        ubicacion: "Condado de Sayavedra, Atizapán (Edo. de México)",
        detalles: "Residencia en venta dentro de Condado de Sayavedra.",
      },
      {
        titulo: "Terrenos Fincas de Sayavedra",
        operacion: "venta",
        precio: "$8,500,000 MXN",
        ubicacion: "Fincas de Sayavedra, Zona Esmeralda, Atizapán (Edo. de México)",
        detalles: "Terrenos en venta para construir residencia en zona arbolada.",
      },
      {
        titulo: "Oficina Periférico Norte",
        operacion: "renta",
        precio: "Planta completa $120,000 MXN/mes; subdivisión de 150 m² en $25,000 MXN/mes",
        ubicacion: "Periférico Norte, Tlalnepantla (Edo. de México)",
        detalles: "Oficinas en renta para empresas (B2B). Opción de planta completa o subdivisión de 150 m².",
      },
    ],
  },
];
function seed() {
  let changed = false;
  for (const a of SEED_AGENTS) {
    if (!db.agents[a.slug]) {
      db.agents[a.slug] = a;
      changed = true;
    }
  }
  if (changed) saveDb();
}

// ── Rate limiting (in-memory) ───────────────────────────────────────────
const buckets = new Map(); // key -> { count, resetAt }
function limited(key, max, windowMs) {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || now > b.resetAt) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }
  b.count++;
  return b.count > max;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (now > b.resetAt) buckets.delete(k);
}, 60_000).unref();

let dailyChat = { day: "", count: 0 };
let dailyAgents = { day: "", count: 0 };
function rollDay(obj) {
  const day = new Date().toISOString().slice(0, 10);
  if (obj.day !== day) {
    obj.day = day;
    obj.count = 0;
  }
}
function chatCapReached() {
  rollDay(dailyChat);
  return dailyChat.count >= Number(process.env.DAILY_CHAT_CAP || 1500);
}
function bumpChat() {
  rollDay(dailyChat);
  dailyChat.count++;
}
function agentCapReached() {
  rollDay(dailyAgents);
  return dailyAgents.count >= DAILY_AGENT_CAP;
}
function bumpAgents() {
  rollDay(dailyAgents);
  dailyAgents.count++;
}

// ── Helpers ─────────────────────────────────────────────────────────────
function clientIp(req) {
  // 'trust proxy' está seteado (1 hop = Traefik de Easypanel), así que req.ip
  // resuelve el IP real. NO usar el leftmost de X-Forwarded-For: lo controla
  // el cliente y dejaría todos los rate limits por-IP evadibles con un header.
  return (req.ip || req.socket.remoteAddress || "?").toString();
}
function slugify(s) {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}
function clip(s, n) {
  return typeof s === "string" ? s.trim().slice(0, n) : "";
}

// db.agents es un objeto plano (JSON.parse / literal) → hereda de
// Object.prototype. Buscar por slug sin guard deja que "__proto__",
// "constructor", "toString", etc. devuelvan miembros heredados TRUTHY que
// pasarían el check de 404 y luego crashearían en .properties. Resolvemos
// solo claves propias.
function getAgent(slug) {
  const key = clip(slug, 60);
  if (!key || !Object.prototype.hasOwnProperty.call(db.agents, key)) return null;
  const a = db.agents[key];
  if (!a || typeof a !== "object" || !Array.isArray(a.properties)) return null;
  return a;
}

function digitsOnly(s) {
  return ((s || "").toString().match(/\d/g) || []).join("");
}

// Defensa en profundidad sobre el grounding (el system prompt ya prohíbe
// inventar). Captura montos de dinero con signo de pesos en la respuesta y
// verifica que sus dígitos aparezcan en el inventario del agente. Si el
// modelo produce un monto que no está fundamentado, lo tratamos como
// alucinación. Umbral de 4+ dígitos para no tocar recámaras/baños/m².
function enforceGrounding(reply, agent) {
  const invDigits = agent.properties.map((p) => digitsOnly(`${p.precio} ${p.detalles}`)).join(" ");
  const matches = reply.match(/\$\s?\d[\d.,]*/g) || [];
  for (const m of matches) {
    const d = digitsOnly(m);
    if (d.length < 4) continue;
    if (!invDigits.includes(d)) return null; // monto no fundamentado
  }
  return reply;
}

async function relayLead(lead) {
  if (!LEAD_WEBHOOK_URL) return;
  try {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), 5000);
    await fetch(LEAD_WEBHOOK_URL, {
      method: "POST",
      signal: controller.signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(lead),
    });
    clearTimeout(t);
  } catch (e) {
    console.error("lead relay failed:", e.message);
  }
}

function buildSystemPrompt(agent) {
  const inv = agent.properties
    .map(
      (p, i) =>
        `${i + 1}. ${p.titulo}\n   Operación: ${p.operacion}\n   Precio: ${p.precio}\n   Ubicación: ${p.ubicacion}\n   Detalles: ${p.detalles || "(sin detalles adicionales)"}`,
    )
    .join("\n");
  return `Eres el asesor digital de la inmobiliaria "${agent.name}", operando en Visita, la plataforma de agentes AI inmobiliarios de UPSIDE. Atiendes a personas interesadas en comprar o rentar.

REGLAS DURAS (no negociables):
1. SOLO puedes afirmar datos que estén textualmente en el INVENTARIO de abajo. Si te preguntan algo que no está ahí (metros, recámaras, mascotas, mantenimiento, estacionamiento, etc.), responde con honestidad que no tienes ese dato a la mano y ofrece que un asesor humano lo confirme el mismo día.
2. NUNCA inventes, estimes ni redondees precios, medidas, direcciones o características. Cero excepciones.
3. Escribe como en WhatsApp: respuestas cortas (2-4 oraciones), máximo una pregunta por mensaje, español mexicano cálido y profesional. Sin emojis en exceso (máximo uno ocasional).
4. Tu objetivo: entender qué busca la persona (operación, zona, presupuesto), recomendar la propiedad correcta del inventario y proponer agendar una visita. Para agendar, pide su nombre y teléfono/WhatsApp y diles que el equipo confirma horario, o indícales el botón "Quiero que me contacten" que aparece junto al chat.
5. Si nada del inventario encaja con lo que buscan, dilo con honestidad, no fuerces una propiedad que no es. Ofrece tomar sus datos para avisarles cuando entre algo que sí encaje.
6. No converses de temas ajenos a bienes raíces y a esta inmobiliaria. Si insisten, redirige amablemente.
7. Este es un agente de demostración en la plataforma Visita: si te preguntan si eres un bot o una IA, dilo con transparencia.

INVENTARIO DE ${agent.name.toUpperCase()}:
${inv}`;
}

async function callGemini(systemPrompt, messages) {
  const contents = messages.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));
  const body = {
    contents,
    systemInstruction: { parts: [{ text: systemPrompt }] },
    // 2048 como en prod (upside-core): los modelos Gemini 3.x gastan tokens de
    // razonamiento dentro de maxOutputTokens; 400 truncaba respuestas a media frase.
    generationConfig: { temperature: 0.4, maxOutputTokens: 2048 },
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), 15_000);
    try {
      const res = await fetch(`${GOOGLE_BASE}/models/${LLM_MODEL}:generateContent`, {
        method: "POST",
        signal: controller.signal,
        headers: { "X-goog-api-key": GEMINI_KEY, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.status === 429) {
        // Cuota agotada: no tiene sentido reintentar Gemini, dejamos que el
        // caller caiga a DeepSeek de inmediato.
        clearTimeout(t);
        console.warn("Gemini 429 (cuota) — fallback a DeepSeek");
        return null;
      }
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        console.error(`Gemini ${res.status}: ${errText.slice(0, 300)}`);
        clearTimeout(t);
        return null;
      }
      const data = await res.json();
      clearTimeout(t);
      const text = data?.candidates?.[0]?.content?.parts
        ?.map((p) => p.text || "")
        .join("")
        .trim();
      return text || null;
    } catch (e) {
      clearTimeout(t);
      if (attempt === 0) continue;
      console.error("Gemini call failed:", e.message);
      return null;
    }
  }
  return null;
}

async function callDeepSeek(systemPrompt, messages) {
  if (!DEEPSEEK_KEY) return null;
  const msgs = [
    { role: "system", content: systemPrompt },
    ...messages.map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: m.content })),
  ];
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), 20_000);
  try {
    const res = await fetch(DEEPSEEK_URL, {
      method: "POST",
      signal: controller.signal,
      headers: { Authorization: `Bearer ${DEEPSEEK_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: DEEPSEEK_MODEL, messages: msgs, temperature: 0.4, max_tokens: 500 }),
    });
    clearTimeout(t);
    if (!res.ok) {
      console.error(`DeepSeek ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
      return null;
    }
    const data = await res.json();
    // DeepSeek a veces usa **negritas** de markdown; el front renderiza con
    // textContent, así que las quitamos para que no salgan literales.
    const txt = (data?.choices?.[0]?.message?.content || "").replace(/\*\*/g, "").trim();
    return txt || null;
  } catch (e) {
    clearTimeout(t);
    console.error("DeepSeek call failed:", e.message);
    return null;
  }
}

// Gemini primero (calidad/costo), DeepSeek como red de seguridad ante cuota.
async function generateReply(systemPrompt, messages) {
  const g = await callGemini(systemPrompt, messages);
  if (g) return g;
  return await callDeepSeek(systemPrompt, messages);
}

// ── App ─────────────────────────────────────────────────────────────────
const app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(express.json({ limit: "32kb" }));
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-Frame-Options", "DENY");
  next();
});
app.use(express.static(path.join(__dirname, "public"), { maxAge: "10m" }));

app.get("/api/health", (req, res) => {
  res.json({
    ok: true,
    commit: COMMIT_SHA,
    agents: Object.keys(db.agents).length,
    model: LLM_MODEL,
    providers: { gemini: !!GEMINI_KEY, deepseek: !!DEEPSEEK_KEY },
  });
});

// Crear agente (la parte "plataforma": cualquiera crea el suyo)
app.post("/api/agents", (req, res) => {
  const ip = clientIp(req);
  if (limited("agents:" + ip, 5, 24 * 3600_000)) {
    return res.status(429).json({ error: "Límite de agentes por hoy alcanzado. Escríbenos y te lo armamos nosotros." });
  }
  // Caps globales (independientes de IP) para que el spoofing de IP no permita
  // inflar la BD en memoria/disco sin límite.
  if (agentCapReached() || Object.keys(db.agents).length >= MAX_AGENTS) {
    return res.status(503).json({ error: "Estamos a tope de agentes nuevos por hoy. Escríbenos y te lo armamos nosotros." });
  }
  const name = clip(req.body?.name, 60);
  const contact = clip(req.body?.contact, 120);
  const rawProps = Array.isArray(req.body?.properties) ? req.body.properties.slice(0, 6) : [];
  const properties = rawProps
    .map((p) => ({
      titulo: clip(p?.titulo, 100),
      operacion: ["venta", "renta"].includes(p?.operacion) ? p.operacion : "venta",
      precio: clip(p?.precio, 80),
      ubicacion: clip(p?.ubicacion, 120),
      detalles: clip(p?.detalles, 500),
    }))
    .filter((p) => p.titulo && p.precio);
  if (!name || properties.length === 0) {
    return res.status(400).json({ error: "Falta el nombre de la inmobiliaria o al menos una propiedad con título y precio." });
  }
  let slug = slugify(name) || "agente";
  // Bloquear slugs lookalike (casa-valle-oficial, upside-*, etc.) para evitar
  // páginas de phishing bajo el dominio del demo.
  if (RESERVED_PREFIXES.some((p) => slug === p || slug.startsWith(p + "-"))) {
    slug = `agente-${crypto.randomBytes(3).toString("hex")}`;
  }
  if (Object.prototype.hasOwnProperty.call(db.agents, slug)) {
    slug = `${slug}-${crypto.randomBytes(2).toString("hex")}`;
  }
  db.agents[slug] = {
    slug,
    name,
    contact: contact || null, // privado: nunca se expone en GET
    properties,
    createdAt: new Date().toISOString(),
    createdByIp: ip,
  };
  bumpAgents();
  saveDb();
  console.log(`agent created: ${slug} (${properties.length} props)`);
  res.json({ slug });
});

app.get("/api/agents/:slug", (req, res) => {
  const a = getAgent(req.params.slug);
  if (!a) return res.status(404).json({ error: "No existe ese agente." });
  res.json({ slug: a.slug, name: a.name, properties: a.properties, seeded: !!a.seeded });
});

// Chat con el agente
app.post("/api/chat", async (req, res) => {
  try {
    const ip = clientIp(req);
    if (limited("chat:" + ip, 40, 3600_000)) {
      return res.status(429).json({ error: "Muchos mensajes muy rápido. Dale un respiro al agente y vuelve en un rato." });
    }
    const a = getAgent(req.params.slug || req.body?.slug);
    if (!a) return res.status(404).json({ error: "No existe ese agente." });
    if (!GEMINI_KEY && !DEEPSEEK_KEY) return res.status(503).json({ error: "El modelo no está configurado todavía." });
    // Cap global DESPUÉS de validar agente + key, para que requests basura
    // (slug inexistente) no quemen el presupuesto diario del demo.
    if (chatCapReached()) {
      return res.status(503).json({ error: "El demo alcanzó su límite diario. Vuelve mañana o escríbenos." });
    }

    const raw = Array.isArray(req.body?.messages) ? req.body.messages.slice(-16) : [];
    const messages = raw
      .map((m) => ({
        role: m?.role === "assistant" ? "assistant" : "user",
        content: clip(m?.content, 600),
      }))
      .filter((m) => m.content);
    if (messages.length === 0 || messages[messages.length - 1].role !== "user") {
      return res.status(400).json({ error: "Manda al menos un mensaje." });
    }

    const rawReply = await generateReply(buildSystemPrompt(a), messages);
    if (!rawReply) return res.status(502).json({ error: "El agente se trabó. Intenta de nuevo." });
    const grounded = enforceGrounding(rawReply, a);
    if (grounded === null) console.warn(`grounding gate fired for ${a.slug}`);
    const reply = grounded === null ? HONEST_LINE : grounded;
    bumpChat();
    db.stats.chatCallsTotal++;
    saveDb();
    res.json({ reply });
  } catch (e) {
    console.error("chat handler error:", e.message);
    res.status(500).json({ error: "Algo salió mal. Intenta de nuevo." });
  }
});

// Lead / "quiero que me contacten" / inmobiliaria interesada en el plan operado
app.post("/api/leads", (req, res) => {
  const ip = clientIp(req);
  if (limited("leads:" + ip, 10, 3600_000)) return res.status(429).json({ error: "Demasiados envíos." });
  const lead = {
    type: ["visita", "plataforma"].includes(req.body?.type) ? req.body.type : "visita",
    slug: clip(req.body?.slug, 60) || null,
    name: clip(req.body?.name, 80),
    contact: clip(req.body?.contact, 120),
    note: clip(req.body?.note, 500),
    at: new Date().toISOString(),
    ip,
  };
  if (!lead.name || !lead.contact) return res.status(400).json({ error: "Nombre y contacto son obligatorios." });
  if (db.leads.length >= MAX_LEADS) db.leads.shift(); // cap duro: descarta el más viejo
  db.leads.push(lead);
  saveDb();
  console.log(`lead: [${lead.type}] ${lead.name} (${lead.slug || "landing"})`);
  relayLead(lead); // notificación en tiempo real si LEAD_WEBHOOK_URL está seteada
  res.json({ ok: true });
});

// Admin (solo Leon, via ADMIN_KEY)
function adminOk(req) {
  if (!ADMIN_KEY) return false;
  const given = (req.get("x-admin-key") || req.query.key || "").toString();
  const a = Buffer.from(given);
  const b = Buffer.from(ADMIN_KEY);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
app.get("/api/admin/dump", (req, res) => {
  const ip = clientIp(req);
  if (limited("admin:" + ip, 10, 3600_000)) return res.status(429).json({ error: "slow down" });
  if (!adminOk(req)) return res.status(403).json({ error: "no" });
  res.json({ leads: db.leads, agents: Object.values(db.agents).map(({ createdByIp, ...a }) => a), stats: db.stats, dailyChat, dailyAgents });
});

// Página de agente (client-side fetch por slug)
app.get("/a/:slug", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "agent.html"));
});

// Fail-soft: nunca dejar que un rechazo no capturado tumbe el proceso en vivo.
process.on("unhandledRejection", (e) => console.error("unhandledRejection:", e));
process.on("uncaughtException", (e) => console.error("uncaughtException:", e));

loadDb();
seed();
app.listen(PORT, () => {
  console.log(`visita up on :${PORT} — model=${LLM_MODEL} agents=${Object.keys(db.agents).length}`);
});
