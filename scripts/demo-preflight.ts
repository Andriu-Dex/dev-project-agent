// Read-only readiness check before a live demonstration: it never writes to the database, Trello or GitHub.
// Usage: npm run demo:check -- "<project name>" [dashboard URL]
import pg from 'pg';

const projectName = process.argv[2] ?? 'VisionPass', dashboard = (process.argv[3] ?? 'http://127.0.0.1:5174').replace(/\/$/, '');
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
let failures = 0, warnings = 0;
const report = (level: 'OK' | 'WARN' | 'FAIL', check: string, detail = '') => {
  if (level === 'FAIL') failures++; if (level === 'WARN') warnings++;
  console.log(`[${level.padEnd(4)}] ${check}${detail ? ' - ' + detail : ''}`);
};
const minutes = (from: Date) => Math.round((Date.now() - from.getTime()) / 60_000);
async function reachable(url: string, headers: Record<string, string>) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) }).catch(() => null);
  return response?.status ?? 0;
}

try {
  const health = await fetch(dashboard + '/api/v1/health', { signal: AbortSignal.timeout(5_000) }).then(response => response.json()).catch(() => null);
  report(health?.status === 'ok' && health.database === 'available' ? 'OK' : 'FAIL', 'Dashboard and API', health ? `database ${health.database}` : `no answer at ${dashboard}`);

  const project = (await pool.query<{ id: string; name: string }>('SELECT id,name FROM projects WHERE name ILIKE $1 ORDER BY created_at LIMIT 1', ['%' + projectName + '%'])).rows[0];
  if (!project) { report('FAIL', 'Project', `no project matches "${projectName}"`); process.exitCode = 1; }
  else {
    report('OK', 'Project', project.name);
    const id = project.id;
    const policy = (await pool.query<{ stale_after_minutes: number; confirmed: boolean; acceptance_label: string | null }>('SELECT stale_after_minutes,confirmed,acceptance_label FROM tracking_policy_versions WHERE project_id=$1 ORDER BY version DESC LIMIT 1', [id])).rows[0];
    report(policy?.confirmed ? 'OK' : 'WARN', 'Tracking policy', policy ? `confirmed=${policy.confirmed}, readings valid ${policy.stale_after_minutes} min` : 'missing');

    const snapshot = (await pool.query<{ observed_at: Date; data: { items: { id: string; name: string; labelNames: string[] }[] } }>('SELECT observed_at,data FROM trello_snapshots WHERE project_id=$1 ORDER BY imported_at DESC,id DESC LIMIT 1', [id])).rows[0];
    if (!snapshot || !policy) report('FAIL', 'Latest Trello reading', 'none');
    else {
      const age = minutes(snapshot.observed_at), left = policy.stale_after_minutes - age;
      report(left > 20 ? 'OK' : left > 0 ? 'WARN' : 'FAIL', 'Latest Trello reading', `${age} min old; ${left > 0 ? left + ' min left before proposals are refused' : 'expired: run "Actualizar todo y analizar"'}`);
    }

    const credential = (await pool.query<{ state: string; expires_at: Date | null; error_code: string | null; models: unknown }>('SELECT state,expires_at,error_code,models FROM chatgpt_credentials WHERE project_id=$1 ORDER BY refreshed_at DESC NULLS LAST LIMIT 1', [id])).rows[0];
    if (!credential) report('FAIL', 'ChatGPT connection', 'not connected');
    else report(credential.error_code ? 'FAIL' : 'OK', 'ChatGPT connection', `state ${credential.state}${credential.expires_at ? ', access expires in ' + -minutes(credential.expires_at) + ' min (renewed automatically)' : ''}${credential.error_code ? ', error ' + credential.error_code : ''}`);

    const preference = (await pool.query<{ model: string; data_consent: boolean }>('SELECT model,data_consent FROM project_ai_preferences WHERE project_id=$1', [id])).rows[0];
    report(preference?.data_consent ? 'OK' : 'WARN', 'Project default model', preference ? `${preference.model}, data consent ${preference.data_consent}` : 'not saved: Configuración -> Integraciones IA');

    const trelloKey = process.env.TRELLO_API_KEY, trelloToken = process.env.TRELLO_TOKEN;
    const trello = trelloKey && trelloToken ? await reachable(`https://api.trello.com/1/members/me?fields=id&key=${trelloKey}&token=${trelloToken}`, {}) : 0;
    report(trello === 200 ? 'OK' : 'FAIL', 'Trello read access', trello ? `HTTP ${trello}` : 'unreachable or missing credentials');
    report(process.env.TRELLO_WRITES_ENABLED === 'true' && process.env.TRELLO_WRITE_TOKEN ? 'OK' : 'FAIL', 'Trello writes enabled', 'needed to execute approved proposals');

    const repository = (await pool.query<{ owner: string; repository: string; branch: string }>('SELECT owner,repository,branch FROM github_connections WHERE project_id=$1', [id])).rows[0];
    if (repository) {
      const github = await reachable(`https://api.github.com/repos/${repository.owner}/${repository.repository}/branches/${encodeURIComponent(repository.branch)}`, { Accept: 'application/vnd.github+json', ...(process.env.GITHUB_TOKEN ? { Authorization: 'Bearer ' + process.env.GITHUB_TOKEN } : {}) });
      report(github === 200 ? 'OK' : 'FAIL', 'GitHub read access', `${repository.owner}/${repository.repository}@${repository.branch} HTTP ${github}`);
    } else report('WARN', 'GitHub repository', 'not connected');

    const mail = (await pool.query('SELECT 1 FROM notification_configurations WHERE project_id=$1 LIMIT 1', [id])).rows.length;
    report(mail && process.env.SMTP_HOST ? 'OK' : 'WARN', 'E-mail notifications', mail ? 'configured' : 'not configured');

    const running = (await pool.query("SELECT 1 FROM agent_jobs WHERE project_id=$1 AND status='running'", [id])).rows.length;
    report(running ? 'WARN' : 'OK', 'Agents idle', running ? 'an agent job is still running; a new proposal would be refused' : 'no running agent job');

    // Demonstration material: what the presenter can act on live.
    const alerts = (await pool.query<{ code: string; name: string }>("SELECT code,payload->'finding'->>'itemName' AS name FROM project_alerts WHERE project_id=$1 AND status<>'resolved' AND code IN ('overdue','due_soon') ORDER BY code", [id])).rows;
    report(alerts.length ? 'OK' : 'WARN', 'Date alerts for the suggestion demo', alerts.length ? alerts.map(alert => `${alert.code}: ${alert.name}`).join('; ') : 'none open');
    const label = policy?.acceptance_label ?? 'ACEPTACIÓN PENDIENTE';
    const accepted = new Set((await pool.query<{ item_id: string }>("SELECT DISTINCT ON(item_id) item_id,decision FROM deliverable_acceptances WHERE project_id=$1 ORDER BY item_id,version DESC", [id])).rows.map(row => row.item_id));
    const pendingAcceptance = (snapshot?.data.items ?? []).filter(item => item.labelNames?.includes(label) && !accepted.has(item.id));
    report(pendingAcceptance.length ? 'OK' : 'WARN', 'Cards waiting for acceptance', pendingAcceptance.length ? pendingAcceptance.map(item => item.name).join('; ') : `no card with "${label}" and no decision`);
    const proposals = (await pool.query<{ goal: string }>("SELECT left(v.goal,70) AS goal FROM proposals p JOIN proposal_versions v ON v.proposal_id=p.id AND v.version=p.latest_version WHERE p.project_id=$1 AND v.state='pending_human_approval'", [id])).rows;
    report('OK', 'Proposals waiting for a decision', proposals.length ? proposals.map(row => row.goal).join('; ') : 'none');
  }
} finally {
  await pool.end();
}
console.log(`\n${failures} failure(s), ${warnings} warning(s).`);
if (failures) process.exitCode = 1;
