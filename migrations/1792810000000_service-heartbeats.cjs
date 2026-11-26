exports.up = pgm => pgm.sql(`
  CREATE TABLE service_heartbeats (
    worker text PRIMARY KEY CHECK (worker IN ('operations','notifications','assistant','coverage')),
    interval_ms integer NOT NULL CHECK (interval_ms > 0),
    last_success_at timestamptz,
    last_error_at timestamptz,
    last_error_code text CHECK (last_error_code IS NULL OR last_error_code ~ '^[A-Z][A-Z0-9_]{0,39}$'),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
  );
  GRANT SELECT, INSERT, UPDATE ON service_heartbeats TO dev_project_agent_app;
`);
exports.down = pgm => { pgm.dropTable('service_heartbeats'); };
