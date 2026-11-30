import { useEffect, useState } from 'react';
import type { ProjectAccess, ProviderOverview, ReasoningEffort } from '@dev-project-agent/contracts';
import { AgentModelSelect } from './AgentModelSelect';
import { ReasoningSelect } from './ReasoningSelect';
import { readAgentProviders } from './agentProviders';

export function DefaultModelCard({ project, csrfToken }: { project: ProjectAccess; csrfToken: string }) {
  const root = `/api/v1/projects/${project.id}`;
  const [providers, setProviders] = useState<ProviderOverview | null>(null), [loadError, setLoadError] = useState('');
  const [model, setModel] = useState(''), [effort, setEffort] = useState<ReasoningEffort | ''>(''), [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void readAgentProviders(root, controller.signal).then(value => {
      setProviders(value);
      setModel(value.preference?.model ?? value.connection.models[0]?.slug ?? '');
      setEffort(value.preference?.reasoningEffort ?? '');
      setConsent(value.preference?.dataConsent ?? false);
    }).catch(() => { if (!controller.signal.aborted) setLoadError('No se pudieron consultar los proveedores conectados.'); });
    return () => controller.abort();
  }, [root]);
  async function save() {
    setBusy(true); setNotice(null);
    try {
      const response = await fetch(root + '/ai-preference', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken }, body: JSON.stringify({ model, reasoningEffort: effort || null, dataConsent: consent }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message);
      setProviders(current => current && { ...current, preference: result.preference });
      setNotice({ ok: true, text: 'Guardado. El asistente, las alertas y las demás pantallas usarán este modelo.' });
    } catch (error) {
      setNotice({ ok: false, text: error instanceof Error && error.message ? error.message : 'No se pudo guardar.' });
    } finally { setBusy(false); }
  }
  const models = providers?.connection.models ?? [], saved = providers?.preference;
  const unchanged = !!saved && saved.model === model && (saved.reasoningEffort ?? '') === effort && saved.dataConsent === consent;
  return (
    <section className="proposal-editor-card default-model-card" aria-labelledby="default-model-title">
      <header className="editor-card-header"><div>
        <h3 id="default-model-title">Modelo del proyecto</h3>
        <p>Se usa automáticamente en el asistente, las sugerencias de alertas, las propuestas y la revisión de código. En cada pantalla puedes elegir otro solo para esa acción.</p>
      </div></header>
      <div className="editor-card-body">
        {loadError ? <p role="alert" className="form-error">{loadError}</p>
          : !providers ? <p role="status">Consultando proveedores…</p>
          : !models.length ? <p className="muted">Primero conecta ChatGPT u Ollama más abajo; después elige aquí el modelo del proyecto.</p>
          : <>
            <div className="default-model-grid">
              <AgentModelSelect id="default-model" models={models} value={model} disabled={busy || !project.canManageProject} onChange={value => { setModel(value); setEffort(''); }} />
              <ReasoningSelect id="default-model-effort" model={models.find(item => item.slug === model)} value={effort} onChange={setEffort} disabled={busy || !project.canManageProject} />
            </div>
            <label className="checkbox-label"><input type="checkbox" checked={consent} disabled={busy || !project.canManageProject} onChange={event => setConsent(event.target.checked)} />
              Autorizo enviar al modelo los datos de seguimiento del proyecto (tarjetas, alertas, informes y propuestas) cuando se use el asistente o se pidan sugerencias. No autoriza cambios en Trello ni en GitHub; el código fuente se sigue autorizando en cada revisión.</label>
            {project.canManageProject
              ? <div className="default-model-footer">
                <span className="muted">{saved ? `Guardado el ${new Date(saved.updatedAt).toLocaleString('es-EC', { timeZone: 'America/Guayaquil' })}.` : 'Todavía no hay un modelo del proyecto.'}</span>
                <button type="button" disabled={busy || !model || unchanged} onClick={() => void save()}>{busy ? 'Guardando…' : 'Guardar modelo del proyecto'}</button>
              </div>
              : <p className="muted">Solo el gestor puede cambiar el modelo del proyecto.</p>}
            {notice && <p role={notice.ok ? 'status' : 'alert'} className={notice.ok ? 'assistant-notice' : 'form-error'}>{notice.text}</p>}
          </>}
      </div>
    </section>
  );
}
