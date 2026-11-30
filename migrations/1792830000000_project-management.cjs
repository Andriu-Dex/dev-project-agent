exports.up = pgm => pgm.sql(`
  ALTER TABLE projects ADD CONSTRAINT projects_name_length CHECK (char_length(name) BETWEEN 1 AND 120);
  GRANT INSERT ON project_memberships, trello_connections, github_connections TO dev_project_agent_app;
`);
exports.down = pgm => pgm.sql(`
  REVOKE INSERT ON project_memberships, trello_connections, github_connections FROM dev_project_agent_app;
  ALTER TABLE projects DROP CONSTRAINT projects_name_length;
`);
