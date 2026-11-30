import pg from 'pg';
import {runner} from 'node-pg-migrate';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import staticFiles from '@fastify/static';
import {chromium,expect} from '@playwright/test';
import {buildApp} from '../apps/server/src/app.ts';
import {hashPassword} from '../apps/server/src/modules/auth/password.ts';
import {boardFixture,boardId,listId} from '../apps/server/src/integrations/trello/fixtures.ts';
import {normalizeBoard} from '../apps/server/src/integrations/trello/normalize.ts';
import {ReportService} from '../apps/server/src/modules/reports/service.ts';
import {AssistantWorkflows} from '../apps/server/src/modules/assistant/workflows.ts';

// Only this disposable database is modified. No external workers or credentials are configured.
const name='dpa_assistant_ui_'+Date.now(),admin=new pg.Client({connectionString:process.env.DATABASE_URL});
const ownerUrl=new URL(process.env.DATABASE_URL);ownerUrl.pathname='/'+name;
const runtimeUrl=new URL(process.env.APP_DATABASE_URL);runtimeUrl.pathname='/'+name;
let owner,pool,app,browser,created=false;
const output='work/assistant-validation';
await admin.connect();
try {
  await admin.query(`CREATE DATABASE "${name}"`);created=true;
  await runner({databaseUrl:ownerUrl.href,dir:'migrations',direction:'up',migrationsTable:'schema_migrations',count:Infinity,verbose:false,log:()=>{}});
  owner=new pg.Client({connectionString:ownerUrl.href});await owner.connect();
  const project=(await owner.query("INSERT INTO projects(name) VALUES('Proyecto sintético del asistente') RETURNING id")).rows[0].id;
  const password='Synthetic-chat-ui-2026!';
  const actor=(await owner.query('INSERT INTO users(login,display_name,password_hash) VALUES($1,$2,$3) RETURNING *',['chat-ui-manager','Gestor sintético',await hashPassword(password)])).rows[0];
  await owner.query("INSERT INTO project_memberships(project_id,user_id,role) VALUES($1,$2,'manager')",[project,actor.id]);
  await owner.query('INSERT INTO trello_connections(project_id,board_id,operational_list_ids) VALUES($1,$2,$3)',[project,boardId,JSON.stringify([listId])]);
  const board=boardFixture();board.cards[0].name='3.7 Auditoría de permisos';
  await owner.query("INSERT INTO trello_snapshots(project_id,source,observed_at,data,changes) VALUES($1,'api',clock_timestamp(),$2,'[]')",[project,JSON.stringify(normalizeBoard(board,boardId,[listId]))]);
  pool=new pg.Pool({connectionString:runtimeUrl.href});
  const reports=new ReportService(pool),workflows=new AssistantWorkflows(pool,reports),origins=[];
  app=buildApp({checkDatabase:async()=>{},auth:{database:pool,sessionSecret:randomBytes(48).toString('hex'),allowedOrigins:origins,secureCookies:false,trello:{database:pool,credentials:null},reports,assistantWorkflows:workflows}});
  await app.register(staticFiles,{root:resolve('apps/web/dist')});
  const origin=await app.listen({host:'127.0.0.1',port:0});origins.push(origin);
  browser=await chromium.launch({headless:true});
  const context=await browser.newContext({viewport:{width:1280,height:1000}});
  await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  const page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(origin);await page.getByLabel('Usuario',{exact:true}).fill(actor.login);await page.getByLabel('Contraseña',{exact:true}).fill(password);await page.getByRole('button',{name:'Ingresar',exact:true}).click();
  const launcher=page.getByRole('button',{name:'Abrir asistente del proyecto',exact:true});await launcher.click();
  const dialog=page.getByRole('dialog',{name:'Tu asistente de proyecto'}),input=dialog.getByLabel('Escribe tu solicitud',{exact:true});
  async function send(text){await input.fill(text);await dialog.getByRole('button',{name:'Enviar solicitud',exact:true}).click();await expect(dialog.getByText('Procesando solicitud…',{exact:false})).toHaveCount(0);}
  await expect(dialog.getByRole('button',{name:'¿Qué necesita atención?',exact:true})).toBeEnabled();
  await send('Revisa la actividad 3.7');await expect(dialog.locator('.assistant-answer').last()).toContainText('Test member');
  await send('¿Quién es responsable?');await expect(dialog.locator('.assistant-answer').last()).toContainText('Test member');
  await dialog.getByText('Fuentes y límites (1)',{exact:true}).last().click();await expect(dialog.locator('.assistant-evidence').last()).toContainText('Lectura guardada');
  await send('Actualiza fuentes, revisa alertas y genera un informe');
  await expect(dialog.locator('.assistant-plan li')).toHaveCount(3);
  expect((await owner.query('SELECT count(*)::int AS count FROM assistant_workflows WHERE project_id=$1',[project])).rows[0].count).toBe(0);
  await dialog.getByRole('button',{name:'Iniciar secuencia revisada',exact:false}).click();
  await expect(dialog.getByRole('button',{name:'Confirmar solicitud',exact:true})).toBeDisabled();
  await dialog.getByRole('checkbox',{name:'He revisado el contenido y confirmo esta solicitud.',exact:true}).check();
  await dialog.getByRole('button',{name:'Confirmar solicitud',exact:true}).click();
  await expect(dialog.locator('.assistant-workflow')).toHaveCount(1);
  await workflows.tick();
  const run=(await workflows.list(project,actor.id))[0];
  await owner.query("UPDATE supervision_jobs SET status='partial',finished_at=clock_timestamp() WHERE id=$1",[run.steps[0].jobId]);
  await workflows.tick();
  await page.reload();await launcher.click();await expect(dialog.locator('.assistant-workflow>strong')).toHaveText('Requiere revisión');
  expect((await owner.query('SELECT count(*)::int AS count FROM report_jobs WHERE project_id=$1',[project])).rows[0].count).toBe(0);
  await dialog.getByRole('button',{name:'Iniciar otro tema',exact:true}).click();await expect(dialog.locator('.assistant-answer')).toHaveCount(0);
  await send('¿Quién es responsable?');await expect(dialog.locator('.assistant-answer')).toHaveCount(1);await expect(dialog.locator('.assistant-answer').last()).toContainText('¿A qué actividad');
  await page.reload();await launcher.click();await expect(dialog.locator('.assistant-answer')).toHaveCount(1);
  await dialog.getByRole('button',{name:'Cargar mensajes anteriores'}).click();await expect(dialog.locator('.assistant-answer').nth(1)).toBeVisible();
  await mkdir(output,{recursive:true});
  await page.screenshot({path:output+'/desktop-light.png',animations:'disabled'});
  await input.press('Escape');await expect(launcher).toBeFocused();
  await page.evaluate(()=>{document.documentElement.dataset.theme='dark';localStorage.setItem('theme','dark');});await launcher.click();
  await page.screenshot({path:output+'/desktop-dark.png',animations:'disabled'});
  await page.setViewportSize({width:390,height:844});await expect(dialog).toBeVisible();
  await page.screenshot({path:output+'/mobile-dark.png',animations:'disabled'});

  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await expect.poll(()=>dialog.evaluate(element=>element.scrollWidth<=element.clientWidth)).toBe(true);
  await page.screenshot({path:output+'/mobile-dark.png',animations:'disabled'});
  expect(errors).toEqual([]);
  await writeFile(output+'/ui-result.json',JSON.stringify({checkedAt:new Date().toISOString(),passed:true,checks:['follow-up evidence','separate confirmation','durable reload','partial result stops report','new topic','focus restoration','mobile overflow','no page errors'],externalCalls:false},null,2));
  console.log('Assistant UI checks passed. Screenshots saved under '+output+'.');
} finally {
  await browser?.close();await app?.close();await pool?.end();await owner?.end();
  if(created){await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid()',[name]);await admin.query(`DROP DATABASE "${name}"`);}
  await admin.end();
}
