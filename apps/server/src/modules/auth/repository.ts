import type pg from 'pg';
import type { ProjectAccess, ProjectRole } from '@dev-project-agent/contracts';

export type AuthDatabase = Pick<pg.Pool, 'query'>;
export interface AuthUser {
  id: string;
  login: string;
  display_name: string;
  password_hash: string;
  active: boolean;
  auth_version: number;
}

export class AuthRepository {
  constructor(readonly database: AuthDatabase) {}

  async findUser(login: string): Promise<AuthUser | null> {
    const result = await this.database.query<AuthUser>('SELECT id, login, display_name, password_hash, active, auth_version FROM users WHERE login = $1', [login]);
    return result.rows[0] ?? null;
  }

  async getUser(userId: string): Promise<AuthUser | null> {
    const result = await this.database.query<AuthUser>('SELECT id, login, display_name, password_hash, active, auth_version FROM users WHERE id = $1', [userId]);
    return result.rows[0] ?? null;
  }

  async projectForUser(userId: string, projectId?: string): Promise<ProjectAccess | null> {
    const result = await this.database.query<{ id: string; name: string; time_zone: string; role: ProjectRole; trello_member_id: string | null }>(
      'SELECT p.id, p.name, p.time_zone, m.role, m.trello_member_id FROM projects p JOIN project_memberships m ON m.project_id = p.id WHERE m.user_id = $1 AND m.active = true AND ($2::uuid IS NULL OR p.id = $2) ORDER BY p.created_at, p.id LIMIT 1',
      [userId, projectId ?? null],
    );
    const row = result.rows[0];
    return row ? { id: row.id, name: row.name, timeZone: row.time_zone, role: row.role, canManageProject: row.role === 'manager', trelloMemberId: row.trello_member_id ?? null } : null;
  }

  async defaultProjectId(): Promise<string | null> {
    const result = await this.database.query<{ id: string }>('SELECT id FROM projects ORDER BY created_at, id LIMIT 1');
    return result.rows[0]?.id ?? null;
  }

  async members(projectId: string) {
    const result = await this.database.query<{ id: string; display_name: string; role: ProjectRole; trello_member_id: string | null }>(
      'SELECT u.id, u.display_name, m.role, m.trello_member_id FROM project_memberships m JOIN users u ON u.id = m.user_id WHERE m.project_id = $1 AND m.active = true AND u.active = true ORDER BY u.display_name, u.id', [projectId],
    );
    return result.rows.map(row => ({ id: row.id, displayName: row.display_name, role: row.role, trelloMemberId: row.trello_member_id ?? null }));
  }

  async setTrelloMemberId(projectId: string, actor: AuthUser, userId: string, trelloMemberId: string | null) {
    const value = trelloMemberId?.trim() || null;
    if (value && !/^[a-f0-9]{24}$/.test(value)) throw Object.assign(new Error('Invalid Trello member id.'), { code: 'INVALID_REQUEST' });
    const permission = await this.database.query(
      'SELECT u.id FROM users u JOIN project_memberships m ON m.user_id = u.id WHERE u.id = $1 AND u.active = true AND u.auth_version = $2 AND m.project_id = $3 AND m.active = true AND m.role = $4',
      [actor.id, actor.auth_version, projectId, 'manager'],
    );
    if (!permission.rows.length) throw Object.assign(new Error('Forbidden.'), { code: 'FORBIDDEN' });
    const updated = await this.database.query(
      'UPDATE project_memberships SET trello_member_id = $3 WHERE project_id = $1 AND user_id = $2 AND active = true RETURNING user_id',
      [projectId, userId, value],
    );
    if (!updated.rows.length) throw Object.assign(new Error('Not found.'), { code: 'NOT_FOUND' });
    await this.audit(projectId, actor.id, 'auth.members.trello', 'succeeded', userId);
    return this.members(projectId);
  }

  async audit(projectId: string, actorId: string | null, action: string, outcome: string, resourceId: string) {
    await this.database.query(
      'INSERT INTO audit_events (project_id, actor_type, actor_id, action, resource_type, resource_id, outcome) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [projectId, actorId ? 'user' : 'system', actorId, action, 'authentication', resourceId, outcome],
    );
  }
}
