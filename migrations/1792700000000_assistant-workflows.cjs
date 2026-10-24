exports.up = pgm => pgm.sql(`
  CREATE INDEX assistant_messages_history_idx ON assistant_messages(project_id,user_id,created_at DESC,id DESC);
  CREATE TABLE assistant_workflows (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), project_id uuid REFERENCES projects NOT NULL,
    user_id uuid REFERENCES users NOT NULL, auth_version integer NOT NULL,
    message_id uuid REFERENCES assistant_messages NOT NULL,
    request_key uuid NOT NULL,
    status text NOT NULL DEFAULT 'running' CHECK(status IN ('running','succeeded','blocked','cancelled')),
    steps jsonb NOT NULL, error_code text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE(project_id,user_id,message_id), UNIQUE(project_id,user_id,request_key)
  );
  CREATE INDEX assistant_workflows_active_idx ON assistant_workflows(created_at) WHERE status='running';
  GRANT SELECT,INSERT ON assistant_workflows TO dev_project_agent_app;
  GRANT UPDATE(status,steps,error_code,updated_at) ON assistant_workflows TO dev_project_agent_app;
`);
exports.down = pgm => { pgm.dropTable('assistant_workflows'); pgm.dropIndex('assistant_messages',['project_id','user_id','created_at','id'],{name:'assistant_messages_history_idx'}); };
