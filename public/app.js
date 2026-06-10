// Visita — frontend compartido (landing + página de agente)
(function () {
  "use strict";

  // ── Chat widget ────────────────────────────────────────────────────────
  function initChat(box, slug, greeting) {
    const log = box.querySelector(".chat-log");
    const form = box.querySelector(".chat-input");
    const input = form.querySelector("input");
    const sendBtn = form.querySelector("button");
    const chips = box.querySelectorAll(".chip");
    const history = []; // {role, content}
    let busy = false;

    function push(role, content) {
      const div = document.createElement("div");
      div.className = "msg " + (role === "user" ? "user" : "bot");
      div.textContent = content;
      log.appendChild(div);
      log.scrollTop = log.scrollHeight;
    }
    function typing(on) {
      let t = log.querySelector(".msg.typing");
      if (on && !t) {
        t = document.createElement("div");
        t.className = "msg typing";
        t.textContent = "escribiendo…";
        log.appendChild(t);
        log.scrollTop = log.scrollHeight;
      } else if (!on && t) t.remove();
    }

    async function send(text) {
      if (busy || !text.trim()) return;
      busy = true;
      sendBtn.disabled = true;
      input.value = "";
      push("user", text);
      history.push({ role: "user", content: text });
      typing(true);
      try {
        const res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ slug, messages: history }),
        });
        const data = await res.json().catch(() => ({}));
        typing(false);
        if (!res.ok) {
          push("bot", data.error || "Algo salió mal. Intenta de nuevo.");
        } else {
          push("bot", data.reply);
          history.push({ role: "assistant", content: data.reply });
        }
      } catch {
        typing(false);
        push("bot", "Sin conexión. Intenta de nuevo.");
      }
      busy = false;
      sendBtn.disabled = false;
      input.focus();
    }

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      send(input.value);
    });
    chips.forEach(function (c) {
      c.addEventListener("click", function () {
        send(c.textContent);
      });
    });

    if (greeting) {
      push("bot", greeting);
      history.push({ role: "assistant", content: greeting });
    }
    return { send };
  }

  function renderInventory(ul, properties) {
    ul.innerHTML = "";
    properties.forEach(function (p) {
      const li = document.createElement("li");
      const b = document.createElement("b");
      b.textContent = p.titulo;
      const span = document.createElement("span");
      span.textContent = (p.operacion === "renta" ? "Renta · " : "Venta · ") + p.precio + " · " + p.ubicacion;
      li.appendChild(b);
      li.appendChild(span);
      ul.appendChild(li);
    });
  }

  async function postLead(payload, okEl, btn) {
    btn.disabled = true;
    try {
      const res = await fetch("/api/leads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      okEl.textContent = res.ok ? "Listo. Te contactamos lo antes posible." : data.error || "No se pudo enviar.";
    } catch {
      okEl.textContent = "Sin conexión, intenta de nuevo.";
    }
    btn.disabled = false;
  }

  // ── Página: agente (/a/:slug) ──────────────────────────────────────────
  const agentChat = document.getElementById("agent-chat");
  if (agentChat) {
    const slug = decodeURIComponent(location.pathname.split("/").pop() || "");
    fetch("/api/agents/" + encodeURIComponent(slug))
      .then(function (r) {
        if (!r.ok) throw new Error("404");
        return r.json();
      })
      .then(function (a) {
        document.title = a.name + " — agente digital en Visita";
        document.getElementById("agency-name").textContent = a.name;
        document.getElementById("chat-title").textContent = a.name;
        const share = document.getElementById("share-url");
        share.value = location.href;
        document.getElementById("copy-btn").addEventListener("click", function () {
          navigator.clipboard.writeText(share.value).then(function () {
            document.getElementById("copy-btn").textContent = "Copiado";
            setTimeout(function () {
              document.getElementById("copy-btn").textContent = "Copiar link";
            }, 1500);
          });
        });
        renderInventory(document.getElementById("inventory"), a.properties);
        const chipsWrap = agentChat.querySelector(".chips");
        const suggestions = [];
        if (a.properties.some(function (p) { return p.operacion === "renta"; })) suggestions.push("¿Qué tienen en renta?");
        if (a.properties.some(function (p) { return p.operacion === "venta"; })) suggestions.push("¿Qué tienen en venta?");
        suggestions.push("Quiero agendar una visita");
        suggestions.forEach(function (s) {
          const btn = document.createElement("button");
          btn.className = "chip";
          btn.textContent = s;
          chipsWrap.appendChild(btn);
        });
        initChat(
          agentChat,
          slug,
          "Hola, soy el asesor digital de " + a.name + ". ¿Qué anda buscando: comprar o rentar?"
        );
        const lfSend = document.getElementById("lf-send");
        lfSend.addEventListener("click", function () {
          postLead(
            {
              type: "visita",
              slug: slug,
              name: document.getElementById("lf-name").value,
              contact: document.getElementById("lf-contact").value,
              note: "Solicitud de contacto desde página de agente",
            },
            document.getElementById("lf-ok"),
            lfSend
          );
        });
      })
      .catch(function () {
        document.getElementById("agency-name").textContent = "Este agente no existe (o se reinició el demo).";
        agentChat.style.display = "none";
      });
  }

  // ── Página: landing ────────────────────────────────────────────────────
  const demoChat = document.getElementById("demo-chat");
  if (demoChat) {
    const slug = demoChat.getAttribute("data-slug");
    fetch("/api/agents/" + encodeURIComponent(slug))
      .then(function (r) { return r.json(); })
      .then(function (a) {
        renderInventory(document.getElementById("demo-inventory"), a.properties);
      })
      .catch(function () {});
    initChat(
      demoChat,
      slug,
      "Hola, soy el asesor digital de Casa Valle. ¿Qué anda buscando: comprar, rentar o algo para su empresa?"
    );
  }

  const createForm = document.getElementById("create-form");
  if (createForm) {
    const propsWrap = document.getElementById("props");
    const errEl = document.getElementById("create-error");

    function propRow() {
      const div = document.createElement("div");
      div.className = "prop-row";
      div.innerHTML =
        '<button type="button" class="rm" title="Quitar">×</button>' +
        '<div class="grid2">' +
        '<div class="field"><label>Título *</label><input type="text" maxlength="100" data-k="titulo" placeholder="Casa en Lomas Verdes" /></div>' +
        '<div class="field"><label>Operación</label><select data-k="operacion"><option value="venta">Venta</option><option value="renta">Renta</option></select></div>' +
        '<div class="field"><label>Precio *</label><input type="text" maxlength="80" data-k="precio" placeholder="$4,500,000 MXN" /></div>' +
        '<div class="field"><label>Ubicación</label><input type="text" maxlength="120" data-k="ubicacion" placeholder="Naucalpan, Edo. de México" /></div>' +
        "</div>" +
        '<div class="field"><label>Detalles (recámaras, baños, m², lo que el agente puede afirmar)</label><textarea maxlength="500" data-k="detalles" placeholder="3 recámaras, 2.5 baños, 180 m² de construcción, jardín, 2 estacionamientos."></textarea></div>';
      div.querySelector(".rm").addEventListener("click", function () {
        if (propsWrap.children.length > 1) div.remove();
      });
      return div;
    }
    propsWrap.appendChild(propRow());
    document.getElementById("add-prop").addEventListener("click", function () {
      if (propsWrap.children.length < 6) propsWrap.appendChild(propRow());
    });

    createForm.addEventListener("submit", async function (e) {
      e.preventDefault();
      errEl.textContent = "";
      const properties = Array.from(propsWrap.children).map(function (row) {
        const get = function (k) {
          const el = row.querySelector('[data-k="' + k + '"]');
          return el ? el.value.trim() : "";
        };
        return {
          titulo: get("titulo"),
          operacion: get("operacion"),
          precio: get("precio"),
          ubicacion: get("ubicacion"),
          detalles: get("detalles"),
        };
      }).filter(function (p) { return p.titulo || p.precio; });
      const btn = document.getElementById("create-btn");
      btn.disabled = true;
      try {
        const res = await fetch("/api/agents", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: document.getElementById("f-name").value.trim(),
            contact: document.getElementById("f-contact").value.trim(),
            properties: properties,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          errEl.textContent = data.error || "No se pudo crear el agente.";
          btn.disabled = false;
          return;
        }
        location.href = "/a/" + data.slug;
      } catch {
        errEl.textContent = "Sin conexión, intenta de nuevo.";
        btn.disabled = false;
      }
    });

    // lead de plataforma en pricing
    const openLead = document.getElementById("open-lead");
    openLead.addEventListener("click", function (e) {
      e.preventDefault();
      document.getElementById("platform-lead").style.display = "block";
    });
    const plSend = document.getElementById("pl-send");
    plSend.addEventListener("click", function () {
      postLead(
        {
          type: "plataforma",
          name: document.getElementById("pl-name").value,
          contact: document.getElementById("pl-contact").value,
          note: "Interés en plan operado (landing)",
        },
        document.getElementById("pl-ok"),
        plSend
      );
    });
  }
})();
