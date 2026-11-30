import { useEffect, useState, type FormEvent } from 'react';
import type { ProjectSummary } from '@dev-project-agent/contracts';

type Board = { id: string; name: string; shortLink: string };
type Repository = { owner: string; repository: string; defaultBranch: string; private: boolean };
type Sources = { boards: Board[] | null; repositories: Repository[] | null };

const empty = { name: '', trelloBoard: '', repository: '', branch: '' };
const MANUAL = '__manual__';

// Accepts "owner/repository" or a GitHub URL so users can paste whatever they copied.
export function parseRepository(value: string) {
  const match = /^(?:https?:\/\/github\.com\/)?([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100}?)(?:\.git)?\/?$/.exec(value.trim());
  return match ? { owner: match[1]!, repository: match[2]! } : null;
}

function ProjectDetails({ project, csrfToken, onUpdated }: { project: ProjectSummary; csrfToken: string; onUpdated: (project: ProjectSummary) => void }) {
  const [name, setName] = useState(project.name), [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState('');
  async function rename(event: FormEvent) {
    event.preventDefault(); setBusy(true); setNotice('');
    try {
      const response = await fetch(`/api/v1/projects/${project.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken }, body: JSON.stringify({ name: name.trim() }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message);
      onUpdated(result); setEditing(false);
    } catch (error) {
      setNotice(error instanceof Error && error.message ? error.message : 'No se pudo cambiar el nombre.');
    } finally { setBusy(false); }
  }
  const github = project.github;
  return (
    <section className="project-details" aria-label={`Detalles de ${project.name}`}>
      <div className="project-details-header">
        {editing ? (
          <form className="project-rename" onSubmit={event => void rename(event)}>
            <input aria-label="Nombre del proyecto" required maxLength={120} value={name} onChange={event => setName(event.target.value)} autoFocus />
            <button type="submit" disabled={busy || !name.trim() || name.trim() === project.name}>Guardar</button>
            <button type="button" className="secondary-button" onClick={() => { setEditing(false); setName(project.name); setNotice(''); }}>Cancelar</button>
          </form>
        ) : (
          <>
            <h4>{project.name}</h4>
            {project.canManageProject && <button type="button" className="secondary-button" onClick={() => setEditing(true)}>Cambiar nombre</button>}
          </>
        )}
      </div>
      {notice && <p role="alert" className="form-error">{notice}</p>}
      <dl className="project-details-grid">
        <div><dt>Tablero de Trello</dt><dd>{project.trelloBoardId ? <a href={`https://trello.com/b/${project.trelloBoardId}`} target="_blank" rel="noreferrer">Abrir tablero</a> : 'Sin tablero'}</dd></div>
        <div><dt>Repositorio</dt><dd>{github ? <a href={`https://github.com/${github.owner}/${github.repository}`} target="_blank" rel="noreferrer">{github.owner}/{github.repository}</a> : 'Sin repositorio'}</dd></div>
        <div><dt>Propietario en GitHub</dt><dd>{github?.owner ?? '—'}</dd></div>
        <div><dt>Rama supervisada</dt><dd>{github ? <code>{github.branch}</code> : '—'}</dd></div>
        <div><dt>Integrantes</dt><dd>{project.memberCount}</dd></div>
        <div><dt>Tu rol</dt><dd>{project.canManageProject ? 'Gestor' : 'Consulta'}</dd></div>
        <div><dt>Reglas de seguimiento</dt><dd>{project.policyConfirmed ? 'Confirmadas' : 'Por defecto, sin confirmar'}</dd></div>
        <div><dt>Creado</dt><dd>{new Date(project.createdAt).toLocaleDateString('es-EC', { dateStyle: 'long', timeZone: project.timeZone })}</dd></div>
      </dl>
    </section>
  );
}

export function ProjectSettings({ projects, csrfToken, canCreate, onCreated, onUpdated }: { projects: ProjectSummary[]; csrfToken: string; canCreate: boolean; onCreated: (project: ProjectSummary) => void; onUpdated: (project: ProjectSummary) => void }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = projects.find(project => project.id === selectedId);
  const [form, setForm] = useState(empty);
  const [sources, setSources] = useState<Sources | null>(null);
  const [manualBoard, setManualBoard] = useState(false), [manualRepository, setManualRepository] = useState(false);
  const [branches, setBranches] = useState<string[] | null>(null), [branchError, setBranchError] = useState('');
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState('');
  const repository = form.repository.trim() ? parseRepository(form.repository) : null;
  const repositoryInvalid = !!form.repository.trim() && !repository;

  useEffect(() => {
    if (!canCreate) return;
    fetch('/api/v1/projects/sources').then(response => response.ok ? response.json() : null).then((result: Sources | null) => {
      setSources(result ?? { boards: null, repositories: null });
      if (!result?.boards?.length) setManualBoard(true);
      if (!result?.repositories?.length) setManualRepository(true);
    }).catch(() => { setSources({ boards: null, repositories: null }); setManualBoard(true); setManualRepository(true); });
  }, [canCreate]);

  useEffect(() => {
    setBranches(null); setBranchError('');
    if (!repository) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/v1/projects/sources/branches?${new URLSearchParams({ owner: repository.owner, repository: repository.repository })}`, { signal: controller.signal })
        .then(async response => {
          const result = await response.json();
          if (!response.ok) throw new Error(result.message);
          const names: string[] = result.branches;
          setBranches(names);
          const fallback = sources?.repositories?.find(row => row.owner === repository.owner && row.repository === repository.repository)?.defaultBranch;
          setForm(current => names.includes(current.branch) ? current : { ...current, branch: names.includes('develop') ? 'develop' : fallback && names.includes(fallback) ? fallback : names[0] ?? '' });
        })
        .catch(error => { if (!controller.signal.aborted) setBranchError(error instanceof Error && error.message ? error.message : 'No se pudieron consultar las ramas.'); });
    }, 400);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [repository?.owner, repository?.repository]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (repositoryInvalid || (repository && !branches?.includes(form.branch))) return;
    setBusy(true); setNotice('');
    const github = repository ? { ...repository, branch: form.branch } : null;
    try {
      const response = await fetch('/api/v1/projects', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken }, body: JSON.stringify({ name: form.name.trim(), trelloBoard: form.trelloBoard.trim(), github }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message);
      setForm(empty);
      onCreated(result);
    } catch (error) {
      setNotice(error instanceof Error && error.message ? error.message : 'No se pudo crear el proyecto.');
    } finally { setBusy(false); }
  }

  const repositoryValue = repository ? `${repository.owner}/${repository.repository}` : '';
  const branchReady = !repository || !!branches?.includes(form.branch);
  return (
    <div className="proposal-editor-card">
      <header className="editor-card-header"><div><h3>Proyectos</h3><p>Cada proyecto tiene su propio tablero de Trello, repositorio de GitHub, alertas, propuestas y reportes.</p></div></header>
      <div className="editor-card-body project-settings">
        <ul className="project-cards">
          {projects.map(project => (
            <li key={project.id}>
              <button type="button" className="project-card" aria-expanded={selectedId === project.id} onClick={() => setSelectedId(current => current === project.id ? null : project.id)}>
                <span className="project-card-avatar" aria-hidden="true">{project.name.slice(0, 2).toUpperCase()}</span>
                <span className="project-card-name">{project.name}</span>
                <span className="project-card-role">{project.canManageProject ? 'Gestor' : 'Consulta'}</span>
              </button>
            </li>
          ))}
        </ul>
        {selected ? <ProjectDetails key={selected.id} project={selected} csrfToken={csrfToken} onUpdated={onUpdated} /> : <p className="muted project-hint">Selecciona un proyecto para ver sus detalles.</p>}
        {canCreate ? (
          <form className="project-form" onSubmit={event => void submit(event)} aria-busy={busy} autoComplete="off">
            <h4>Nuevo proyecto</h4>
            <label className="project-field">Nombre del proyecto
              <input required maxLength={120} name="project-name" placeholder="Ej.: VisionPass" value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} />
            </label>
            <fieldset className="project-source">
              <legend>Trello</legend>
              <label className="project-field">Tablero
                {manualBoard ? (
                  <input required placeholder="https://trello.com/b/…" value={form.trelloBoard} onChange={event => setForm({ ...form, trelloBoard: event.target.value })} />
                ) : (
                  <select required value={form.trelloBoard} disabled={!sources} onChange={event => event.target.value === MANUAL ? (setManualBoard(true), setForm({ ...form, trelloBoard: '' })) : setForm({ ...form, trelloBoard: event.target.value })}>
                    <option value="">{sources ? 'Selecciona un tablero' : 'Cargando tableros…'}</option>
                    {sources?.boards?.map(board => <option key={board.id} value={board.id}>{board.name}</option>)}
                    <option value={MANUAL}>Otro tablero (pegar enlace)…</option>
                  </select>
                )}
                <small>{sources && !sources.boards ? 'No se pudieron listar los tableros de la conexión de Trello; pega el enlace.' : 'Tableros visibles para la conexión de Trello del servicio. Se supervisan todas sus listas abiertas.'}</small>
              </label>
            </fieldset>
            <fieldset className="project-source">
              <legend>GitHub <span>opcional</span></legend>
              <div className="project-source-row">
                <label className="project-field">Repositorio
                  {manualRepository ? (
                    <input placeholder="propietario/repositorio o enlace" aria-invalid={repositoryInvalid} value={form.repository} onChange={event => setForm({ ...form, repository: event.target.value })} />
                  ) : (
                    <select value={repositoryValue} disabled={!sources} onChange={event => event.target.value === MANUAL ? (setManualRepository(true), setForm({ ...form, repository: '' })) : setForm({ ...form, repository: event.target.value })}>
                      <option value="">{sources ? 'Sin repositorio' : 'Cargando repositorios…'}</option>
                      {sources?.repositories?.map(row => <option key={`${row.owner}/${row.repository}`} value={`${row.owner}/${row.repository}`}>{row.owner}/{row.repository}{row.private ? ' · privado' : ''}</option>)}
                      <option value={MANUAL}>Otro repositorio (escribir)…</option>
                    </select>
                  )}
                  <small className={repositoryInvalid ? 'form-error' : undefined}>{repositoryInvalid ? 'Usa el formato propietario/repositorio, sin espacios.' : manualRepository ? 'El token del servicio debe tener acceso a este repositorio.' : 'Si falta un repositorio, concédele acceso al token de GitHub del servicio.'}</small>
                </label>
                <label className="project-field">Rama supervisada
                  <select required={!!repository} disabled={!branches?.length} value={form.branch} onChange={event => setForm({ ...form, branch: event.target.value })}>
                    {!repository ? <option value="">Elige un repositorio</option> : !branches ? <option value="">{branchError ? 'Sin acceso' : 'Consultando ramas…'}</option> : branches.map(name => <option key={name} value={name}>{name}</option>)}
                  </select>
                  <small className={branchError ? 'form-error' : undefined}>{branchError || 'La rama donde trabaja el equipo. Las correcciones se proponen en ramas nuevas.'}</small>
                </label>
              </div>
            </fieldset>
            <div className="project-form-footer">
              <p className="muted">Se comprueba el acceso con las credenciales del servicio antes de crear. Las reglas de seguimiento empiezan con valores por defecto sin confirmar.</p>
              <button type="submit" disabled={busy || repositoryInvalid || !branchReady}>{busy ? 'Comprobando acceso…' : 'Crear proyecto'}</button>
            </div>
          </form>
        ) : <p className="muted">Solo quien gestiona un proyecto puede crear otro.</p>}
        {notice && <p role="alert" className="form-error">{notice}</p>}
      </div>
    </div>
  );
}
