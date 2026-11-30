exports.up = pgm => pgm.sql(`
  CREATE TABLE project_ai_preferences (
    project_id uuid PRIMARY KEY REFERENCES projects,
    model text NOT NULL CHECK (char_length(model) BETWEEN 1 AND 100),
    reasoning_effort text CHECK (reasoning_effort IN ('low','medium','high','xhigh','max')),
    data_consent boolean NOT NULL,
    updated_by uuid NOT NULL REFERENCES users,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
  );
  GRANT SELECT, INSERT, UPDATE ON project_ai_preferences TO dev_project_agent_app;
`);
exports.down = pgm => pgm.sql('DROP TABLE project_ai_preferences;');
