import { useState, type FormEvent } from 'react';
import type { ProjectAccess } from '@dev-project-agent/contracts';

const empty = { name: '', trelloBoard: '', owner: '', repository: '', branch: 'develop' };

export function ProjectSettings({ projects, csrfToken, canCreate, onCreated }: { projects: ProjectAccess[]; csrfToken: string; canCreate: boolean; onCreated: (project: ProjectAccess) => void }) {
  const [form, setForm] = useState(empty);
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setNotice('');
    const github = form.owner.trim() ? { owner: form.owner.trim(), repository: form.repository.trim(), branch: form.branch.trim() } : null;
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
  return (
    <div className="proposal-editor-card">
      <header className="editor-card-header"><div><h3>Proyectos</h3><p>Cada proyecto tiene su propio tablero de Trello, repositorio de GitHub, alertas, propuestas y reportes.</p></div></header>
      <div className="editor-card-body">
        <ul className="project-list">{projects.map(project => <li key={project.id}><strong>{project.name}</strong> · {project.canManageProject ? 'Gestor' : 'Consulta'}</li>)}</ul>
        {canCreate ? (
          <form className="settings-grid" onSubmit={event => void submit(event)} aria-busy={busy}>
            <h4>Nuevo proyecto</h4>
            <label>Nombre<input required maxLength={120} value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} /></label>
            <label>Tablero de Trello (enlace o identificador)<input required placeholder="https://trello.com/b/…" value={form.trelloBoard} onChange={event => setForm({ ...form, trelloBoard: event.target.value })} /></label>
            <label>Propietario en GitHub (opcional)<input value={form.owner} onChange={event => setForm({ ...form, owner: event.target.value })} /></label>
            <label>Repositorio<input required={!!form.owner.trim()} value={form.repository} onChange={event => setForm({ ...form, repository: event.target.value })} /></label>
            <label>Rama supervisada<input required={!!form.owner.trim()} value={form.branch} onChange={event => setForm({ ...form, branch: event.target.value })} /></label>
            <p className="muted">Se usan las credenciales de Trello y GitHub del servicio y se comprueba el acceso antes de crear. Se supervisan las listas abiertas del tablero. La política de seguimiento empieza con valores por defecto sin confirmar.</p>
            <button type="submit" className="secondary-button" disabled={busy}>Crear proyecto</button>
          </form>
        ) : <p className="muted">Solo quien gestiona un proyecto puede crear otro.</p>}
        {notice && <p role="alert" className="form-error">{notice}</p>}
      </div>
    </div>
  );
}
