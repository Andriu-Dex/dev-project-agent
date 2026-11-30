import type {AiPreference,ReasoningEffort} from '@dev-project-agent/contracts';
import type {AuthDatabase} from '../auth/repository.js';

// The project's default model is only a convenience for the dashboard: every request still names its model
// explicitly, so a changed default never silently switches the provider of a job already started.
export async function readAiPreference(database:AuthDatabase,projectId:string):Promise<AiPreference|null> {
  const row=(await database.query<{model:string;reasoning_effort:ReasoningEffort|null;data_consent:boolean;updated_at:Date}>(
    'SELECT model,reasoning_effort,data_consent,updated_at FROM project_ai_preferences WHERE project_id=$1',[projectId])).rows[0];
  return row?{model:row.model,reasoningEffort:row.reasoning_effort,dataConsent:row.data_consent,updatedAt:row.updated_at.toISOString()}:null;
}

export async function saveAiPreference(database:AuthDatabase,projectId:string,userId:string,preference:Omit<AiPreference,'updatedAt'>) {
  await database.query(`INSERT INTO project_ai_preferences(project_id,model,reasoning_effort,data_consent,updated_by) VALUES($1,$2,$3,$4,$5)
    ON CONFLICT (project_id) DO UPDATE SET model=EXCLUDED.model,reasoning_effort=EXCLUDED.reasoning_effort,data_consent=EXCLUDED.data_consent,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()`,
    [projectId,preference.model,preference.reasoningEffort,preference.dataConsent,userId]);
  return readAiPreference(database,projectId);
}
