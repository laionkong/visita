# Visita

**Plataforma de agentes AI inmobiliarios.** Crea el empleado digital de tu inmobiliaria en 2 minutos, pruébalo en un chat en vivo y, si te convence, lo conectamos a tu WhatsApp real — operado y certificado.

Construida en México por [UPSIDE](https://wa.me/5215562144415) sobre la operación real de Casa Valle (Atizapán, Edo. de México): un agente inmobiliario de producción por WhatsApp, con enforcement anti-alucinación de precios, grounding por propiedad y QA multi-turno antes de cada deploy.

## Por qué

- Una inmobiliaria tarda en promedio **15.3 horas** en contestar un lead, y **48%** de las consultas nunca reciben respuesta ([WAV Group](https://www.wavgroup.com/2014/01/13/agent-responsiveness-study-reveals-critical-flaws-in-real-estate-lead-response/)).
- Contestar en 5 minutos en vez de 30 da **21x** más probabilidad de calificar el lead (MIT / InsideSales).
- La validación ya existe: EliseAI superó los $100M de ARR automatizando conversación inmobiliaria en EUA. En español no existe el equivalente. Visita es esa apuesta.

## Qué hace hoy (v0.1)

- **Crea tu agente gratis**: cargas tu inmobiliaria + 1-6 propiedades → obtienes un link compartible (`/a/tu-inmobiliaria`) con un chat en vivo.
- **Grounding estricto**: el agente solo afirma lo que está en el inventario que cargaste. Si no tiene el dato, lo dice y ofrece confirmarlo con un humano. No inventa precios: además del prompt, un gate en código revisa la respuesta y bloquea cualquier monto que no esté en el inventario.
- **Captura de leads**: botón "quiero que me contacten" por agente.
- **Agente #1 sembrado**: Casa Valle, con inventario real.

## Qué es el negocio (el plan operado)

Crear y probar agentes es gratis. El servicio es conectarlo a tu WhatsApp con la API oficial de Meta, agenda contra tu calendario, escalación a humano, certificación QA multi-turno antes de encender, y reporte semanal. Operado por nosotros.

- Piloto fundador: $3,900 MXN/mes + setup (3 lugares).
- Plan completo: $8,500 MXN/mes + setup.

## Stack

Express (Node 20) + frontend estático vanilla + Gemini (Google AI Studio) con system prompt de grounding estricto. Storage JSON en disco. Una sola imagen Docker.

```bash
# correr local
npm install
GEMINI_API_KEY=tu_key npm start
# abre http://localhost:3000
```

Variables de entorno:

| Var | Qué |
|---|---|
| `GEMINI_API_KEY` | Key de Google AI Studio (requerida para el chat) |
| `LLM_MODEL` | default `gemini-3.5-flash` |
| `ADMIN_KEY` | habilita `GET /api/admin/dump?key=` (leads + agentes) |
| `DATA_DIR` | default `./data` |
| `DAILY_CHAT_CAP` | tope global de mensajes/día (default 1500) |

## Roadmap corto

1. Conexión WhatsApp Cloud API por cliente (el plan operado).
2. Wizard ficha→wiki de grounding profundo por propiedad.
3. Atribución de visitas por campaña.
4. Certificación QA self-serve (personas sintéticas multi-turno contra tu agente).

---

Hecho por [Leon Arroyo](https://github.com/laionkong) / UPSIDE. MIT.
