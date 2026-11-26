exports.up = pgm => pgm.sql(`
  ALTER TABLE tracking_policy_versions
    ADD COLUMN code_evidence_labels jsonb NOT NULL DEFAULT '[]',
    ADD COLUMN code_progress_days integer NOT NULL DEFAULT 7 CHECK (code_progress_days BETWEEN 1 AND 90),
    ADD COLUMN sprint_label_pattern text NOT NULL DEFAULT '^SPRINT\\s+(\\d+)$',
    ADD COLUMN acceptance_label text NOT NULL DEFAULT 'ACEPTACIÓN PENDIENTE';
  ALTER TABLE tracking_policy_versions ADD CONSTRAINT tracking_code_evidence_labels_type CHECK (jsonb_typeof(code_evidence_labels)='array');
  ALTER TABLE project_memberships ADD COLUMN trello_member_id text CHECK (trello_member_id IS NULL OR trello_member_id ~ '^[a-f0-9]{24}$');
  CREATE TABLE code_activity_links (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL REFERENCES projects,
    run_id uuid NOT NULL,
    item_id text NOT NULL,
    source_kind text NOT NULL CHECK (source_kind IN ('commit','branch')),
    ref text NOT NULL,
    sha text NOT NULL,
    observed_at timestamptz,
    author text,
    UNIQUE (project_id, run_id, item_id, source_kind, sha, ref)
  );
  ALTER TABLE code_activity_links ADD CONSTRAINT code_activity_links_run_fkey
    FOREIGN KEY (project_id, run_id) REFERENCES supervision_runs (project_id, id) ON DELETE RESTRICT;
  CREATE INDEX code_activity_links_item ON code_activity_links (project_id, item_id, run_id);
  CREATE TABLE deliverable_acceptances (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL REFERENCES projects,
    item_id text NOT NULL,
    version integer NOT NULL CHECK (version > 0),
    decision text NOT NULL CHECK (decision IN ('accepted','rejected')),
    accepted_by_name text NOT NULL,
    decided_at timestamptz NOT NULL,
    note text NOT NULL DEFAULT '',
    evidence_url text,
    source_card_hash text NOT NULL CHECK (source_card_hash ~ '^[a-f0-9]{64}$'),
    actor_id uuid NOT NULL REFERENCES users,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (project_id, item_id, version)
  );
  CREATE INDEX deliverable_acceptances_item ON deliverable_acceptances (project_id, item_id, version DESC);
  GRANT SELECT, INSERT ON code_activity_links, deliverable_acceptances TO dev_project_agent_app;
  GRANT UPDATE (trello_member_id) ON project_memberships TO dev_project_agent_app;
`);
exports.down = pgm => pgm.sql(`
  REVOKE UPDATE (trello_member_id) ON project_memberships FROM dev_project_agent_app;
  DROP TABLE deliverable_acceptances;
  DROP TABLE code_activity_links;
  ALTER TABLE project_memberships DROP COLUMN trello_member_id;
  ALTER TABLE tracking_policy_versions DROP CONSTRAINT tracking_code_evidence_labels_type;
  ALTER TABLE tracking_policy_versions DROP COLUMN code_evidence_labels, DROP COLUMN code_progress_days, DROP COLUMN sprint_label_pattern, DROP COLUMN acceptance_label;
`);
