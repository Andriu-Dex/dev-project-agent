import { createHash } from 'node:crypto';

export type CallbackPageKind = 'success' | 'error';

interface CallbackPageVariant {
  title: string;
  badge: string;
  heading: string;
  description: string;
  items: readonly string[];
  footer: string;
  iconPath: string;
}

const VARIANTS: Record<CallbackPageKind, CallbackPageVariant> = {
  success: {
    title: 'ChatGPT conectado',
    badge: 'Conexión verificada',
    heading: 'ChatGPT conectado',
    description:
      'Identidad, permisos y modelos verificados. Puedes cerrar esta pestaña y volver al panel. La evaluación se inicia desde el panel y utiliza solo datos sintéticos.',
    items: [
      'Identidad y sesión validadas de forma segura.',
      'Permisos y catálogo de modelos listos para el proyecto.',
      'Las evaluaciones desde el panel usan únicamente casos sintéticos.',
    ],
    footer: 'Ya puedes cerrar esta pestaña (<kbd>Ctrl</kbd> + <kbd>W</kbd>) y continuar en el panel.',
    iconPath:
      '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  },
  error: {
    title: 'Conexión no completada',
    badge: 'Autorización interrumpida',
    heading: 'No se pudo conectar ChatGPT',
    description:
      'Vuelve al panel para revisar el estado e iniciar un nuevo intento. No compartas la dirección de esta página.',
    items: [
      'El enlace de autorización puede haber caducado, cancelarse o haberse usado antes.',
      'No se almacenaron credenciales parciales en tu proyecto.',
      'Regresa a Configuración → Integraciones IA para iniciar un nuevo intento.',
    ],
    footer: 'Cierra esta pestaña de forma segura y no compartas esta dirección URL.',
    iconPath:
      '<circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>',
  },
};

const CALLBACK_STYLES = `
:root {
  --bg: #f3f6f8;
  --surface: #ffffff;
  --surface-subtle: #f8fafc;
  --border: #dce4e9;
  --text: #0f172a;
  --muted: #475569;
  --shadow: 0 18px 42px rgba(15, 23, 42, 0.08), 0 2px 6px rgba(15, 23, 42, 0.04);
  --tone: #059669;
  --tone-bg: rgba(16, 185, 129, 0.12);
  --tone-border: rgba(16, 185, 129, 0.28);
  --kbd-bg: #eef2f6;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0b0f19;
    --surface: #131b2e;
    --surface-subtle: #182238;
    --border: #1e293b;
    --text: #f8fafc;
    --muted: #94a3b8;
    --shadow: 0 22px 50px rgba(0, 0, 0, 0.45);
    --tone: #34d399;
    --tone-bg: rgba(16, 185, 129, 0.14);
    --tone-border: rgba(52, 211, 153, 0.3);
    --kbd-bg: #1e293b;
  }
}
* { box-sizing: border-box; }
html, body { height: 100%; }
body {
  margin: 0;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  background: var(--bg);
  color: var(--text);
  line-height: 1.6;
  -webkit-font-smoothing: antialiased;
}
.page {
  min-height: 100dvh;
  display: grid;
  place-items: center;
  padding: 24px;
  background-image: radial-gradient(circle at 50% 0%, var(--tone-bg), transparent 55%);
}
.card {
  width: 100%;
  max-width: 490px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 18px;
  padding: 28px 30px;
  box-shadow: var(--shadow);
}
.card.is-error {
  --tone: #dc2626;
  --tone-bg: rgba(239, 68, 68, 0.1);
  --tone-border: rgba(239, 68, 68, 0.28);
}
@media (prefers-color-scheme: dark) {
  .card.is-error {
    --tone: #f87171;
    --tone-bg: rgba(248, 113, 113, 0.14);
    --tone-border: rgba(248, 113, 113, 0.3);
  }
}
.card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 22px;
}
.brand {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.02em;
  color: var(--muted);
}
.badge {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 4px 11px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  color: var(--tone);
  background: var(--tone-bg);
  border: 1px solid var(--tone-border);
}
.badge-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--tone);
}
.hero {
  display: flex;
  align-items: center;
  gap: 16px;
  margin-bottom: 14px;
}
.icon-box {
  width: 52px;
  height: 52px;
  border-radius: 14px;
  background: var(--tone-bg);
  border: 1px solid var(--tone-border);
  color: var(--tone);
  display: grid;
  place-items: center;
  flex-shrink: 0;
}
h1 {
  margin: 0;
  font-size: 22px;
  font-weight: 700;
  letter-spacing: -0.02em;
  line-height: 1.25;
}
.lead {
  margin: 0 0 20px;
  font-size: 14px;
  color: var(--muted);
}
.details {
  margin: 0;
  padding: 14px 16px 14px 32px;
  background: var(--surface-subtle);
  border: 1px solid var(--border);
  border-radius: 12px;
  font-size: 13px;
  color: var(--text);
  display: grid;
  gap: 8px;
}
.details li::marker {
  color: var(--tone);
}
.footer {
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid var(--border);
  font-size: 12px;
  color: var(--muted);
  text-align: center;
}
kbd {
  display: inline-block;
  padding: 1px 6px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  font-weight: 600;
  color: var(--text);
  background: var(--kbd-bg);
  border: 1px solid var(--border);
  border-radius: 5px;
}
@media (max-width: 520px) {
  .card { padding: 22px 20px; }
  .hero { align-items: flex-start; }
  h1 { font-size: 20px; }
}
`.trim();

const STYLE_HASH = createHash('sha256').update(CALLBACK_STYLES, 'utf8').digest('base64');

/** Content-Security-Policy allowing only the hashed inline callback stylesheet and blocking all scripts and external resources. */
export const CHATGPT_CALLBACK_CSP = `default-src 'none'; style-src 'sha256-${STYLE_HASH}'; base-uri 'none'; frame-ancestors 'none'`;

/** Render a standalone, script-free HTML status page for the ChatGPT OAuth callback. */
export function renderChatGPTCallbackPage(kind: CallbackPageKind): string {
  const view = VARIANTS[kind];
  const cardClass = kind === 'error' ? 'card is-error' : 'card is-success';
  const items = view.items.map(item => `<li>${item}</li>`).join('');
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${view.title}</title>
<style>${CALLBACK_STYLES}</style>
</head>
<body>
<main class="page">
  <section class="${cardClass}" aria-labelledby="callback-heading">
    <div class="card-top">
      <span class="brand">Dev Project Agent · Integraciones IA</span>
      <span class="badge"><span class="badge-dot" aria-hidden="true"></span>${view.badge}</span>
    </div>
    <div class="hero">
      <div class="icon-box" aria-hidden="true">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${view.iconPath}</svg>
      </div>
      <h1 id="callback-heading">${view.heading}</h1>
    </div>
    <p class="lead">${view.description}</p>
    <ul class="details">${items}</ul>
    <footer class="footer">${view.footer}</footer>
  </section>
</main>
</body>
</html>`;
}

