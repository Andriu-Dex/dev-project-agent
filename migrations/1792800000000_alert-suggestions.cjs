exports.up = pgm => pgm.sql(`
  CREATE TABLE alert_suggestions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), project_id uuid REFERENCES projects NOT NULL,
    alert_id uuid REFERENCES project_alerts NOT NULL, source_card_hash text NOT NULL CHECK(source_card_hash ~ '^[a-f0-9]{64}$'),
    model text NOT NULL, explanation jsonb NOT NULL, created_by uuid REFERENCES users NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE(project_id,alert_id,source_card_hash,model)
  );
  GRANT SELECT,INSERT ON alert_suggestions TO dev_project_agent_app;
`);
exports.down = pgm => { pgm.dropTable('alert_suggestions'); };
