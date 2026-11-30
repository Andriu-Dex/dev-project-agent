import { useEffect, useRef, useState } from 'react';
import type { ProviderOverview, ReasoningEffort } from '@dev-project-agent/contracts';
import { ModelSettings } from './ModelSettings';
import { readAgentProviders } from './agentProviders';
import { Icon, navigate } from './Workspace';

type OptionId = 'dates' | 'state' | 'members' | 'keep_plan';
type Suggestion = {
  sourceCardHash: string;
  options: { id: OptionId; title: string; detail: string; change?: unknown; missing?: string }[];
  explanation: { summary: string; recommendedOption: OptionId | ''; notes: { optionId: OptionId; note: string }[] } | null;
  createdAt: string | null;
};

export function AlertSuggestionPanel({ projectId, alertId, sourceCardHash, csrfToken, onKeepPlan }: {
  projectId: string;
  alertId: string;
  sourceCardHash: string;
  csrfToken: string;
  onKeepPlan: (note: string) => void;
}) {
  const root = `/api/v1/projects/${projectId}`, path = `${root}/alerts/${alertId}/suggestion`;
  const [open, setOpen] = useState(false), [data, setData] = useState<Suggestion | null>(null), [providers, setProviders] = useState<ProviderOverview | null>(null);
  const [model, setModel] = useState(''), [effort, setEffort] = useState<ReasoningEffort | ''>(''), [consent, setConsent] = useState(false);
  const [due, setDue] = useState(''), [busy, setBusy] = useState(false), [notice, setNotice] = useState(''), [prepared, setPrepared] = useState(false);
  // One key per option and source, so retrying the same request after a network error does not start a second proposal.
  const requestKeys = useRef(new Map<string, string>());

  useEffect(() => { setOpen(false); setData(null); setNotice(''); setPrepared(false); setDue(''); }, [alertId, sourceCardHash]);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void fetch(path, { signal: controller.signal }).then(async response => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.message);
      setData(result);
    }).catch(error => { if (!controller.signal.aborted) setNotice(error instanceof Error && error.message ? error.message : 'No se pudo calcular la sugerencia.'); });
    void readAgentProviders(root, controller.signal).then(value => { setProviders(value); setModel(current => current || value.connection.models[0]?.slug || ''); }).catch(() => { });
    return () => controller.abort();
  }, [open, path, root]);

  async function post(url: string, body: Record<string, unknown>) {
    setBusy(true); setNotice('');
    try {
      const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken }, body: JSON.stringify(body) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message ?? 'No se pudo completar la solicitud.');
      return result;
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'No se pudo completar la solicitud.');
      return null;
    } finally { setBusy(false); }
  }
  const settings = { model, ...(effort ? { reasoningEffort: effort } : {}) };
  async function explain() {
    const result = await post(path, { expectedSourceHash: sourceCardHash, consent: true, ...settings });
    if (result) setData(result);
  }
  async function prepare(optionId: OptionId) {
    const requestedDue = data?.options.find(option => option.id === optionId)?.missing ? due && `${due}:00-05:00` : undefined;
    const keyName = `${optionId}:${sourceCardHash}:${requestedDue ?? ''}:${model}:${effort}`;
    if (!requestKeys.current.has(keyName)) requestKeys.current.set(keyName, crypto.randomUUID());
    const result = await post(path + '/proposal', { expectedSourceHash: sourceCardHash, optionId, ...(requestedDue ? { requestedDue } : {}), ...settings, requestKey: requestKeys.current.get(keyName) });
    if (result) { setPrepared(true); setNotice('Propuesta enviada. El Ejecutor, el Revisor y el Aprobador la revisan en segundo plano (suele tardar uno o dos minutos). Siguiente paso: ábrela en Propuestas, revisa el resultado y decide; Trello solo cambia cuando confirmes la ejecución.'); }
  }

  if (!open) return (
    <section className="drawer-section-card">
      <div className="section-card-header accent"><Icon path="M9 18h6 M10 22h4 M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z" /><h4>Sugerir solución</h4></div>
      <p className="section-instruction">Calcula alternativas concretas para esta alerta con los datos del tablero: una fecha que no desplaza a las sucesoras, completar la actividad si su checklist está cumplido o sumar un responsable con menos carga.</p>
      <button type="button" className="alternative-prepare-btn" onClick={() => setOpen(true)}><span>Sugerir solución</span><Icon path="M5 12h14 M12 5l7 7-7 7" /></button>
    </section>
  );

  const models = providers?.connection.models ?? [], projectConsent = !!providers?.preference?.dataConsent;
  const ready = !!model && (consent || projectConsent) && !busy;
  const blocked = !models.length ? 'Conecta un proveedor en Configuración → Integraciones IA.' : !model ? 'Elige un modelo.' : !(consent || projectConsent) ? 'Marca la autorización para enviar los datos al modelo.' : '';
  return (
    <section className="drawer-section-card" aria-busy={busy}>
      <div className="section-card-header accent"><Icon path="M9 18h6 M10 22h4 M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z" /><h4>Solución sugerida</h4></div>
      {!data && !notice && <p role="status">Calculando alternativas…</p>}
      {data && <>
        {data.explanation
          ? <div className="diagnosis-block"><span className="cause-nature-tag hypothesis">Explicación del modelo · interpretación, no hecho verificado</span><p className="cause-description-text">{data.explanation.summary}</p></div>
          : <p className="section-instruction">Las alternativas y sus valores los calcula el sistema con la lectura que originó la alerta. Puedes pedir al modelo que explique la situación y recomiende una.</p>}
        <div className="suggestion-settings">
          {models.length ? <>
            <ModelSettings id={'suggestion-model-' + alertId} providers={providers} model={model} effort={effort} onModel={value => { setModel(value); setConsent(false); }} onEffort={setEffort} disabled={busy} />
            {!projectConsent && <label className="checkbox-label"><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} disabled={busy} />Autorizo enviar los datos de esta alerta y su actividad al modelo seleccionado. No autoriza cambios en Trello.</label>}
            {!data.explanation && <button type="button" className="secondary-button" disabled={!ready} onClick={() => void explain()}>Explicar y recomendar</button>}
          </> : <p className="muted">Conecta un proveedor en Configuración para pedir la explicación y preparar propuestas.</p>}
        </div>
        <ol className="suggestion-steps">
          <li className={data.explanation ? 'done' : ''}>Opcional: pide al modelo que explique la situación y recomiende una alternativa.</li>
          <li className={prepared ? 'done' : ''}>Elige una alternativa y pulsa <strong>Preparar propuesta</strong>. No cambia Trello todavía.</li>
          <li>En <strong>Propuestas</strong>, cuando el Ejecutor, el Revisor y el Aprobador terminen, decide y confirma la ejecución.</li>
        </ol>
        {blocked && <p className="muted suggestion-blocked">Para preparar una propuesta: {blocked}</p>}
        <div className="alternatives-grid">
          {data.options.map(option => {
            const note = data.explanation?.notes.find(item => item.optionId === option.id)?.note;
            const recommended = data.explanation?.recommendedOption === option.id;
            return (
              <div key={option.id} className={'alternative-box' + (recommended ? ' is-recommended' : '')}>
                <div className="alternative-box-header">
                  <h5>{option.title}</h5>
                  {recommended && <span className="alternative-eligibility-chip eligible">Recomendada</span>}
                </div>
                <p>{option.detail}</p>
                {note && <p className="muted">{note}</p>}
                {option.missing && <label>{option.missing}<input type="datetime-local" value={due} onChange={event => setDue(event.target.value)} disabled={busy || prepared} /></label>}
                <div className="alternative-action-row">
                  {option.id === 'keep_plan'
                    ? <button type="button" className="alternative-prepare-btn" onClick={() => onKeepPlan('Mantener el plan: ')}><span>Mantener el plan</span><Icon path="M5 12h14 M12 5l7 7-7 7" /></button>
                    : <button type="button" className="alternative-prepare-btn" disabled={!ready || prepared || !!option.missing && !due} onClick={() => void prepare(option.id)}><span>Preparar propuesta</span><Icon path="M5 12h14 M12 5l7 7-7 7" /></button>}
                </div>
              </div>
            );
          })}
        </div>
      </>}
      {notice && <p role="status" className="assistant-notice">{notice}</p>}
      {prepared && <button type="button" className="secondary-button" onClick={() => navigate('proposals')}>Ver propuestas</button>}
    </section>
  );
}
