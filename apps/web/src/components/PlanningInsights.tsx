import { useEffect, useRef, useState } from 'react';
import type { ProviderOverview, ReasoningEffort } from '@dev-project-agent/contracts';
import { ModelSettings } from './ModelSettings';
import { readAgentProviders } from './agentProviders';
import { navigate } from './Workspace';
import { localDate } from './OverviewPage';

type Range = { basis: string; optimistic: string | null; pessimistic: string | null; insufficient: boolean; message: string };
type WorkloadRow = { memberId: string; displayName: string; open: number; overdue: number; dueIn7Days: number; completedInCurrentSprint: number; overloaded: boolean };
export type Insights = {
  sprints: { number: number; label: string; planned: number; completedDeclared: number; completionRate: number | null; overdueAtEnd: number; closed: boolean }[];
  forecast: { project: Range; phases: { listId: string; listName: string; open: number; forecast: Range }[]; velocity: number | null };
  criticalPath: { items: { id: string; name: string }[]; cyclic: boolean; message: string };
  workload: WorkloadRow[];
  burndowns: { sprint: number; closed: boolean; planned: number; remaining: number; completedDeclared: number; history: { day: string; planned: number; remaining: number }[] }[];
};
type Acceptance = { itemId: string; version: number; decision: 'accepted' | 'rejected'; acceptedByName: string; decidedAt: string; note: string; evidenceUrl: string | null };

function useJson<T>(url: string, revision = 0) {
  const [data, setData] = useState<T | null>(null), [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setError(false);
    void fetch(url, { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error();
      setData(await response.json());
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [url, revision]);
  return { data, error };
}

const day = (value: string) => new Date(value).toLocaleDateString('es-EC', { timeZone: 'America/Guayaquil', dateStyle: 'long' });
const rangeText = (range: Range) => range.insufficient
  ? range.message
  : day(range.optimistic!) === day(range.pessimistic!) ? `Estimación: alrededor del ${day(range.optimistic!)}` : `Estimación: entre el ${day(range.optimistic!)} y el ${day(range.pessimistic!)}`;

export function ForecastPanel({ projectId }: { projectId: string }) {
  const { data, error } = useJson<Insights>(`/api/v1/projects/${projectId}/planning-insights`);
  return (
    <section className="dashboard-card forecast-card" aria-labelledby="forecast-heading">
      <div className="card-header-flex">
        <div>
          <h3 id="forecast-heading" className="card-heading-title">Pronóstico</h3>
          <p className="card-heading-subtitle">Calculado con la velocidad de los últimos sprints cerrados; no es un compromiso.</p>
        </div>
      </div>
      {error && <p role="alert" className="form-error">No se pudo calcular el pronóstico.</p>}
      {!data && !error && <p role="status">Calculando pronóstico…</p>}
      {data && <>
        <p><strong>Proyecto:</strong> {rangeText(data.forecast.project)}</p>
        {data.forecast.project.basis && <p className="muted">{data.forecast.project.basis}</p>}
        {data.forecast.phases.some(phase => phase.open > 0) && (
          <ul className="forecast-phase-list">
            {data.forecast.phases.filter(phase => phase.open > 0).map(phase => (
              <li key={phase.listId}><strong>{phase.listName}</strong> · {phase.open} abiertas · {rangeText(phase.forecast)}</li>
            ))}
          </ul>
        )}
        <h4>Ruta crítica</h4>
        <p className="muted">{data.criticalPath.message}</p>
        {data.criticalPath.items.length > 0 && <ol className="critical-path-list">{data.criticalPath.items.map(item => <li key={item.id}>{item.name}</li>)}</ol>}
        <Burndown rows={data.burndowns} />
      </>}
    </section>
  );
}

function Burndown({ rows }: { rows: Insights['burndowns'] }) {
  if (!rows.length) return <p className="muted">Sin sprints identificados por etiqueta.</p>;
  const max = Math.max(...rows.map(row => row.planned), 1), width = 40, height = 120;
  return (
    <figure className="burndown-figure">
      <figcaption>Trabajo restante por sprint (lectura actual de Trello)</figcaption>
      <svg viewBox={`0 0 ${rows.length * width + 10} ${height + 24}`} role="img" aria-label="Actividades planificadas y restantes por sprint">
        {rows.map((row, index) => {
          const x = 10 + index * width, planned = row.planned / max * height, remaining = row.remaining / max * height;
          return (
            <g key={row.sprint}>
              <title>{`Sprint ${row.sprint}: ${row.remaining} de ${row.planned} restantes`}</title>
              <rect x={x} y={height - planned} width={14} height={planned} className="burndown-planned" />
              <rect x={x + 16} y={height - remaining} width={14} height={remaining} className="burndown-remaining" />
              <text x={x + 15} y={height + 16} textAnchor="middle" className="burndown-label">S{row.sprint}</text>
            </g>
          );
        })}
      </svg>
      <p className="muted"><span className="legend-swatch burndown-planned" /> Planificadas <span className="legend-swatch burndown-remaining" /> Restantes</p>
      <SprintHistory row={rows.filter(row => !row.closed).at(-1) ?? rows.at(-1)!} />
    </figure>
  );
}

function SprintHistory({ row }: { row: Insights['burndowns'][number] }) {
  const points = row.history;
  if (points.length < 2) return <p className="muted">Sprint {row.sprint}: se necesitan lecturas de Trello de al menos dos días para mostrar su evolución.</p>;
  const width = 300, height = 100, max = Math.max(...points.map(point => point.planned), 1);
  const x = (index: number) => 10 + index * (width - 20) / (points.length - 1), y = (value: number) => 10 + (1 - value / max) * (height - 20);
  const day = (value: string) => value.slice(8, 10) + '/' + value.slice(5, 7);
  return (
    <>
      <p className="burndown-history-title">Evolución del sprint {row.sprint} (última lectura guardada de cada día)</p>
      <svg viewBox={`0 0 ${width} ${height + 16}`} role="img" aria-label={`Actividades restantes del sprint ${row.sprint} por día`}>
        <line x1={x(0)} y1={y(points[0]!.planned)} x2={x(points.length - 1)} y2={y(0)} className="burndown-ideal" />
        <polyline points={points.map((point, index) => `${x(index)},${y(point.remaining)}`).join(' ')} className="burndown-line" />
        {points.map((point, index) => <circle key={point.day} cx={x(index)} cy={y(point.remaining)} r={3} className="burndown-point"><title>{`${day(point.day)}: ${point.remaining} de ${point.planned} restantes`}</title></circle>)}
        <text x={x(0)} y={height + 12} className="burndown-label">{day(points[0]!.day)}</text>
        <text x={x(points.length - 1)} y={height + 12} textAnchor="end" className="burndown-label">{day(points.at(-1)!.day)}</text>
      </svg>
      <p className="muted">La línea punteada es el avance ideal desde la primera lectura. Los días sin lectura guardada no aparecen.</p>
    </>
  );
}

export function TeamWorkload({ projectId }: { projectId: string }) {
  const { data, error } = useJson<Insights>(`/api/v1/projects/${projectId}/planning-insights`);
  if (error) return <p role="alert" className="form-error">No se pudo calcular la carga del equipo.</p>;
  if (!data) return <p role="status">Calculando carga del equipo…</p>;
  return (
    <section className="planning-table-container" aria-labelledby="workload-heading">
      <div className="table-header-bar"><h3 id="workload-heading">Carga del equipo</h3></div>
      <p className="muted">Solo cuenta actividades abiertas asignadas en Trello. Se marca carga alta cuando un integrante tiene al menos el doble de la mediana del equipo; no acredita disponibilidad ni esfuerzo.</p>
      <div className="table-scroll-wrapper">
        <table className="planning-modern-table">
          <thead><tr><th scope="col">Integrante</th><th scope="col">Abiertas</th><th scope="col">Vencidas</th><th scope="col">Vencen en 7 días</th><th scope="col">Completadas en el sprint actual</th></tr></thead>
          <tbody>
            {data.workload.map(row => (
              <tr key={row.memberId}>
                <td>{row.displayName}{row.overloaded && <span className="pill-badge amber">Carga alta</span>}</td>
                <td>{row.open}</td><td>{row.overdue}</td><td>{row.dueIn7Days}</td><td>{row.completedInCurrentSprint}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function CodeEvidence({ projectId, itemId }: { projectId: string; itemId: string }) {
  const { data, error } = useJson<{ links: { sourceKind: 'commit' | 'branch'; ref: string; sha: string; observedAt: string | null; author: string | null; url: string | null }[] }>(`/api/v1/projects/${projectId}/items/${encodeURIComponent(itemId)}/code-evidence`);
  return (
    <div className="drawer-section-card">
      <span className="drawer-section-label">Evidencia de código</span>
      {error && <p className="drawer-empty-text">No se pudo leer la evidencia de código.</p>}
      {data && !data.links.length && <p className="drawer-empty-text">Sin evidencia de código vinculada.</p>}
      {data && data.links.length > 0 && (
        <ul className="dependencies-list">
          {data.links.map(link => (
            <li key={link.sourceKind + link.sha + link.ref} className="dependency-item">
              <div className="dep-info">
                <strong>{link.sourceKind === 'commit' ? 'Commit' : 'Rama'} {link.url ? <a href={link.url} target="_blank" rel="noreferrer">{link.sha.slice(0, 7)}</a> : link.sha.slice(0, 7)}</strong>
                <small>{link.ref.slice(0, 120)}{link.author ? ` · ${link.author}` : ''}{link.observedAt ? ` · ${localDate(link.observedAt)}` : ''}</small>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="muted">La evidencia se vincula por WBS o enlace de la tarjeta en ramas y commits; su ausencia no significa que el trabajo no se hizo.</p>
    </div>
  );
}

// Lists cards still carrying the acceptance label, so the manager can find the acceptance flow without knowing it exists.
export function PendingAcceptances({ projectId, items, onOpen }: { projectId: string; items: { id: string; name: string; labelNames: string[] }[]; onOpen: (id: string) => void }) {
  const { data } = useJson<{ label: string; acceptances: Acceptance[] }>(`/api/v1/projects/${projectId}/acceptances`);
  if (!data) return null;
  const pending = items.filter(item => item.labelNames.includes(data.label));
  if (!pending.length) return null;
  return (
    <div className="next-step-banner pending-acceptances">
      <div>
        <strong>Entregables por aceptar ({pending.length}).</strong> Tienen la etiqueta «{data.label}» en Trello. Ábrelos para registrar la decisión y, si se aceptaron, preparar la propuesta que quita la etiqueta.
        <ul>
          {pending.map(item => {
            const accepted = data.acceptances.find(row => row.itemId === item.id)?.decision === 'accepted';
            return <li key={item.id}><button type="button" className="link-button" onClick={() => onOpen(item.id)}>{item.name}</button>{accepted ? ' · aceptado; falta quitar la etiqueta' : ' · sin decisión registrada'}</li>;
          })}
        </ul>
      </div>
    </div>
  );
}

export function AcceptanceSection({ projectId, itemId, labelNames, canManage, csrfToken }: { projectId: string; itemId: string; labelNames: string[]; canManage: boolean; csrfToken: string }) {
  const [revision, setRevision] = useState(0);
  const { data } = useJson<{ label: string; acceptances: Acceptance[]; hashes: Record<string, string> }>(`/api/v1/projects/${projectId}/acceptances`, revision);
  const [form, setForm] = useState({ decision: 'accepted' as 'accepted' | 'rejected', acceptedByName: '', decidedAt: '', note: '', evidenceUrl: '' });
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState(''), [editing, setEditing] = useState(false);
  if (!data) return null;
  const current = data.acceptances.find(row => row.itemId === itemId), pending = labelNames.includes(data.label);
  if (!current && !pending) return null;
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Guayaquil' });
  async function submit() {
    setBusy(true); setNotice('');
    try {
      // Noon of the chosen day, but never later than now, so a decision taken this morning is not stored in the future.
      const decidedAt = new Date(Math.min(new Date(`${form.decidedAt}T12:00:00-05:00`).getTime(), Date.now())).toISOString();
      const response = await fetch(`/api/v1/projects/${projectId}/items/${encodeURIComponent(itemId)}/acceptances`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify({ decision: form.decision, acceptedByName: form.acceptedByName, decidedAt, note: form.note, ...(form.evidenceUrl ? { evidenceUrl: form.evidenceUrl } : {}), expectedSourceHash: data!.hashes[itemId] }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message);
      setNotice(form.decision === 'accepted' ? 'Aceptación registrada. Siguiente paso: prepara abajo la propuesta para quitar la etiqueta en Trello.' : 'Rechazo registrado. La etiqueta se mantiene en Trello.');
      setForm({ decision: 'accepted', acceptedByName: '', decidedAt: '', note: '', evidenceUrl: '' }); setEditing(false); setRevision(value => value + 1);
    } catch (error) {
      setNotice(error instanceof Error && error.message ? error.message : 'No se pudo registrar la aceptación.');
    } finally { setBusy(false); }
  }
  return (
    <div className="drawer-section-card">
      <span className="drawer-section-label">Aceptación del entregable</span>
      {current
        ? <p><strong>{current.decision === 'accepted' ? 'Aceptada' : 'Rechazada'}</strong> por {current.acceptedByName} el {localDate(current.decidedAt)} (versión {current.version}).{current.note ? ` ${current.note}` : ''}{current.evidenceUrl && <> · <a href={current.evidenceUrl} target="_blank" rel="noreferrer">Evidencia</a></>}</p>
        : <p className="drawer-empty-text">Aceptación pendiente. «Completada declarada» no equivale a aceptada.</p>}
      {canManage && pending && (
        <ol className="suggestion-steps">
          <li className={current?.decision === 'accepted' ? 'done' : ''}>Registra quién revisó el entregable y si lo aceptó. Solo queda en este sistema.</li>
          <li>Si se aceptó, prepara la propuesta para quitar la etiqueta «{data.label}» en Trello.</li>
          <li>En <strong>Propuestas</strong>, cuando los agentes terminen, apruébala y confirma la ejecución.</li>
        </ol>
      )}
      {canManage && pending && current && !editing && <button type="button" className="link-button" onClick={() => setEditing(true)}>Corregir la decisión registrada</button>}
      {canManage && pending && (!current || editing) && (
        <form className="settings-grid" onSubmit={event => { event.preventDefault(); void submit(); }}>
          <label>Decisión<select value={form.decision} onChange={event => setForm({ ...form, decision: event.target.value as 'accepted' | 'rejected' })}><option value="accepted">Aceptada</option><option value="rejected">Rechazada</option></select></label>
          <label>Quién lo revisó y decidió<input required maxLength={200} placeholder="Nombre y rol, p. ej. Ana Pérez (cliente)" value={form.acceptedByName} onChange={event => setForm({ ...form, acceptedByName: event.target.value })} /></label>
          <label>Fecha de la decisión<input required type="date" max={today} value={form.decidedAt} onChange={event => setForm({ ...form, decidedAt: event.target.value })} /></label>
          <label>Nota<input maxLength={2000} placeholder="Qué se revisó o qué falta" value={form.note} onChange={event => setForm({ ...form, note: event.target.value })} /></label>
          <label>Enlace de evidencia (opcional)<input type="url" maxLength={500} placeholder="https://… acta, correo o demo" value={form.evidenceUrl} onChange={event => setForm({ ...form, evidenceUrl: event.target.value })} /></label>
          <button type="submit" className="secondary-button" disabled={busy}>{busy ? 'Registrando…' : current ? 'Registrar corrección' : 'Registrar decisión'}</button>
        </form>
      )}
      {canManage && pending && current?.decision === 'accepted' && <LabelRemovalProposal projectId={projectId} itemId={itemId} label={data.label} sourceHash={data.hashes[itemId] ?? ''} csrfToken={csrfToken} />}
      {notice && <p role="status">{notice}</p>}
    </div>
  );
}

function LabelRemovalProposal({ projectId, itemId, label, sourceHash, csrfToken }: { projectId: string; itemId: string; label: string; sourceHash: string; csrfToken: string }) {
  const [providers, setProviders] = useState<ProviderOverview | null>(null), [model, setModel] = useState(''), [effort, setEffort] = useState<ReasoningEffort | ''>('');
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState(''), [prepared, setPrepared] = useState(false);
  // Reuse the key while the inputs are unchanged so a retry never prepares a second proposal.
  const keys = useRef(new Map<string, string>());
  useEffect(() => {
    const controller = new AbortController();
    void readAgentProviders(`/api/v1/projects/${projectId}`, controller.signal).then(value => { setProviders(value); setModel(current => current || value.connection.models[0]?.slug || ''); }).catch(() => { });
    return () => controller.abort();
  }, [projectId]);
  async function prepare() {
    const keyName = `${sourceHash}:${model}:${effort}`;
    if (!keys.current.has(keyName)) keys.current.set(keyName, crypto.randomUUID());
    setBusy(true); setNotice('');
    try {
      const response = await fetch(`/api/v1/projects/${projectId}/items/${itemId}/acceptance-proposal`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken }, body: JSON.stringify({ expectedSourceHash: sourceHash, model, ...(effort ? { reasoningEffort: effort } : {}), requestKey: keys.current.get(keyName) }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message);
      setPrepared(true); setNotice('Propuesta en preparación. Decidirás en Propuestas y confirmarás su ejecución por separado.');
    } catch (error) {
      setNotice(error instanceof Error && error.message ? error.message : 'No se pudo preparar la propuesta.');
    } finally { setBusy(false); }
  }
  const models = providers?.connection.models ?? [];
  return (
    <div className="suggestion-settings">
      <p className="muted">Puedes preparar una propuesta para quitar la etiqueta «{label}» en Trello. No se ejecuta sin tu aprobación.</p>
      {models.length ? <>
        <ModelSettings id={'acceptance-model-' + itemId} providers={providers} model={model} effort={effort} onModel={setModel} onEffort={setEffort} disabled={busy || prepared} />
        <button type="button" className="secondary-button" disabled={!model || busy || prepared || !sourceHash} onClick={() => void prepare()}>Preparar propuesta para quitar la etiqueta</button>
      </> : <p className="muted">Conecta un proveedor en Configuración para preparar la propuesta.</p>}
      {notice && <p role="status">{notice}</p>}
      {prepared && <button type="button" className="secondary-button" onClick={() => navigate('proposals')}>Ver propuestas</button>}
    </div>
  );
}
