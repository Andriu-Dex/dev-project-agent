import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CHATGPT_CALLBACK_CSP, renderChatGPTCallbackPage } from './callback-page.js';

describe('renderChatGPTCallbackPage', () => {
  it('renders styled success and error HTML matching the strict SHA-256 CSP without scripts or inline style attributes', () => {
    for (const [kind, title, heading] of [
      ['success', 'ChatGPT conectado', 'ChatGPT conectado'],
      ['error', 'Conexión no completada', 'No se pudo conectar ChatGPT'],
    ] as const) {
      const html = renderChatGPTCallbackPage(kind);
      expect(html).toContain(`<title>${title}</title>`);
      expect(html).toContain(`<h1 id="callback-heading">${heading}</h1>`);
      expect(html).not.toMatch(/<script/i);
      expect(html).not.toMatch(/\sstyle=/i);

      const styleMatch = /<style>([\s\S]*?)<\/style>/.exec(html);
      expect(styleMatch).not.toBeNull();
      const digest = createHash('sha256').update(styleMatch![1]!, 'utf8').digest('base64');
      expect(CHATGPT_CALLBACK_CSP).toBe(
        `default-src 'none'; style-src 'sha256-${digest}'; base-uri 'none'; frame-ancestors 'none'`,
      );
    }
  });
});

