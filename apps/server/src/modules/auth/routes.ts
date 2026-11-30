import type {ReasoningEffort} from '@dev-project-agent/contracts';
import {readAiPreference,saveAiPreference} from '../projects/ai-preference.js';
import {createProject,listBranches,listProjects,listProjectSources,renameProject,ProjectError,type ProjectRequest} from '../projects/service.js';
import type {AssistantWorkflows} from '../assistant/workflows.js';
import {registerAssistantRoutes} from '../assistant/routes.js';
import type {AgentProvider} from '../../providers/agents.js';
import {workProgress} from '../operations/progress.js';
import type {CoverageService} from '../code-review/coverage.js';
import {registerCoverageRoutes} from '../code-review/coverage-routes.js';
import type {AlertSuggestions} from '../operations/suggestions.js';
import {registerSuggestionRoutes} from '../operations/suggestion-routes.js';
import type {NotificationService} from '../notifications/service.js';
import {registerNotificationRoutes} from '../notifications/routes.js';
import { randomBytes } from 'node:crypto';
import cookie from '@fastify/cookie';
import session from '@fastify/session';
import csrf from '@fastify/csrf-protection';
import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { SessionResponse } from '@dev-project-agent/contracts';
import type { AuthConfig } from './config.js';
import { AuthRepository, type AuthDatabase, type AuthUser } from './repository.js';
import { hashPassword, verifyPassword } from './password.js';
import { PostgresSessionStore, SESSION_IDLE_MS } from './session-store.js';
import { registerTrelloRoutes, type TrelloOptions } from '../../integrations/trello/routes.js';
import { registerSupervisionRoutes } from '../supervision/routes.js';
import type { SupervisionOptions } from '../supervision/worker.js';
import type { ChatGPTService } from '../../providers/chatgpt/service.js';
import { registerChatGPTRoutes } from '../../providers/chatgpt/routes.js';
import type { ProposalService } from '../proposals/service.js';
import { registerProposalRoutes } from '../proposals/routes.js';

import type {ExecutionService} from '../proposals/execution.js';
import {registerExecutionRoutes} from '../proposals/execution-routes.js';

import type {CodeReviewService} from '../code-review/service.js';
import {registerCodeReviewRoutes} from '../code-review/routes.js';
import type {ReportService} from '../reports/service.js';
import {registerReportRoutes} from '../reports/routes.js';
import type {OperationService} from '../operations/service.js';
import {registerOperationRoutes} from '../operations/routes.js';
import type {PublicationService} from '../code-review/publication.js';
import {registerPublicationRoutes} from '../code-review/publication-routes.js';
import type { OllamaService } from '../../providers/ollama/service.js';
import { registerOllamaRoutes } from '../../providers/ollama/routes.js';

export interface AuthOptions extends AuthConfig { assistantWorkflows?:AssistantWorkflows; assistantProvider?:AgentProvider; database: AuthDatabase; trello?: TrelloOptions; supervision?:SupervisionOptions; chatgpt?:ChatGPTService; ollama?:OllamaService; proposals?:ProposalService; executions?:ExecutionService; codeReview?:CodeReviewService; reports?:ReportService; operations?:OperationService; publications?:PublicationService; notifications?:NotificationService; coverage?:CoverageService; alertSuggestions?:AlertSuggestions }

export async function registerAuth(app: FastifyInstance, options: AuthOptions) {
  const repository = new AuthRepository(options.database);
  const dummyHash = await hashPassword(randomBytes(32).toString('hex'));
  await app.register(cookie);
  await app.register(session, {
    secret: options.sessionSecret,
    cookieName: 'dpa_session',
    store: new PostgresSessionStore(options.database),
    saveUninitialized: false,
    rolling: true,
    cookie: { path: '/', httpOnly: true, sameSite: 'lax', secure: options.secureCookies, maxAge: SESSION_IDLE_MS },
  });
  await app.register(csrf, {
    sessionPlugin: '@fastify/session',
    getToken: request => typeof request.headers['x-csrf-token'] === 'string' ? request.headers['x-csrf-token'] : undefined,
    logLevel: 'debug',
  });
  await app.register(rateLimit, {
    global: false,
  });

  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('Cache-Control', 'no-store');
    return payload;
  });
  app.addHook('onRequest', async (request, reply) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && !options.allowedOrigins.includes(request.headers.origin ?? '')) {
      return reply.code(403).send({ code: 'INVALID_ORIGIN', message: 'El origen de la solicitud no está permitido.', requestId: request.id });
    }
  });

  async function currentUser(request: FastifyRequest): Promise<AuthUser | null> {
    if (!request.session.userId) return null;
    const user = await repository.getUser(request.session.userId);
    if (!user?.active || user.auth_version !== request.session.authVersion) {
      options.chatgpt?.connections.disconnectSession(request.session.sessionId);
      await request.session.regenerate();
      return null;
    }
    return user;
  }

  async function sessionView(request: FastifyRequest, reply: FastifyReply): Promise<SessionResponse> {
    const user = await currentUser(request);
    const csrfToken = reply.generateCsrf();
    if (!user) return { authenticated: false, csrfToken };
    const project = await repository.projectForUser(user.id);
    return {
      authenticated: true,
      csrfToken,
      user: { id: user.id, login: user.login, displayName: user.display_name },
      project,
    };
  }

  async function requireUser(request: FastifyRequest, reply: FastifyReply): Promise<AuthUser | null> {
    const user = await currentUser(request);
    if (!user) {
      reply.code(401).send({ code: 'UNAUTHENTICATED', message: 'Inicia sesión para continuar.', requestId: request.id });
      return null;
    }
    return user;
  }

  app.get<{Params:{projectId:string}}>('/projects/:projectId/work-progress',{schema:{params:{type:'object',required:['projectId'],properties:{projectId:{type:'string',format:'uuid'}}}}},async(request,reply)=>{
    const actor=await requireUser(request,reply);if(!actor)return reply;const project=await repository.projectForUser(actor.id,request.params.projectId);if(!project)return reply.code(404).send({code:'NOT_FOUND',message:'No se encontró el proyecto.'});
    return workProgress(options.database,project.id);
  });
  registerAssistantRoutes(app,options,requireUser,repository);
  app.get('/projects',async(request,reply)=>{
    const user=await requireUser(request,reply);if(!user)return reply;
    return {projects:await listProjects(options.database,user.id)};
  });
  const projectMessages:Record<string,[number,string]>={
    FORBIDDEN:[403,'Solo quien ya gestiona un proyecto puede crear otro.'],NOT_FOUND:[404,'No se encontró el proyecto o no lo gestionas.'],INVALID_NAME:[400,'Indica un nombre de hasta 120 caracteres.'],
    INVALID_BOARD:[400,'Indica el enlace o identificador de un tablero de Trello con al menos una lista abierta.'],BOARD_NOT_ACCESSIBLE:[400,'La conexión de Trello no tiene acceso a ese tablero.'],
    INVALID_REPOSITORY:[400,'Revisa el propietario, el repositorio y la rama de GitHub.'],REPOSITORY_NOT_ACCESSIBLE:[400,'La conexión de GitHub no tiene acceso a ese repositorio o la rama no existe.'],
    SOURCE_NOT_ACCESSIBLE:[400,'La conexión de GitHub no tiene acceso a ese repositorio.'],SOURCE_IN_USE:[409,'Ese tablero o repositorio ya está conectado a un proyecto que no gestionas.'],
    CREDENTIALS_REQUIRED:[503,'Configura la conexión de Trello del servicio antes de crear proyectos.'],SOURCE_UNAVAILABLE:[503,'Trello o GitHub no respondieron. Vuelve a intentar.'],
  };
  const projectSources=()=>({trello:options.trello?.credentials??null,githubToken:options.supervision?.githubToken??null,...(options.trello?.fetcher?{fetcher:options.trello.fetcher}:{})});
  const projectFailure=(error:unknown,request:{id:string},reply:import('fastify').FastifyReply)=>{
    if(!(error instanceof ProjectError))throw error;
    const [status,message]=projectMessages[error.code]??[400,'No se pudo crear el proyecto.'];
    return reply.code(status).send({code:error.code,message,requestId:request.id});
  };
  app.get('/projects/sources',{config:{rateLimit:{max:20,timeWindow:'1 minute'}}},async(request,reply)=>{
    const user=await requireUser(request,reply);if(!user)return reply;
    try{return await listProjectSources(options.database,user,projectSources());}catch(error){return projectFailure(error,request,reply);}
  });
  app.get<{Querystring:{owner:string;repository:string}}>('/projects/sources/branches',{
    schema:{querystring:{type:'object',required:['owner','repository'],properties:{owner:{type:'string',minLength:1,maxLength:100},repository:{type:'string',minLength:1,maxLength:100}}}},
    config:{rateLimit:{max:30,timeWindow:'1 minute'}},
  },async(request,reply)=>{
    const user=await requireUser(request,reply);if(!user)return reply;
    const sources=projectSources();
    try{return {branches:await listBranches(options.database,user,request.query.owner,request.query.repository,sources.githubToken,sources.fetcher)};}catch(error){return projectFailure(error,request,reply);}
  });
  app.patch<{Params:{projectId:string};Body:{name:string}}>('/projects/:projectId',{
    schema:{params:{type:'object',required:['projectId'],properties:{projectId:{type:'string',format:'uuid'}}},body:{type:'object',additionalProperties:false,required:['name'],properties:{name:{type:'string',minLength:1,maxLength:120}}}},
    onRequest:[app.csrfProtection],config:{rateLimit:{max:10,timeWindow:'1 minute'}},
  },async(request,reply)=>{
    const user=await requireUser(request,reply);if(!user)return reply;
    try{return await renameProject(options.database,user,request.params.projectId,request.body.name);}catch(error){return projectFailure(error,request,reply);}
  });
  app.post<{Body:ProjectRequest}>('/projects',{
    schema:{body:{type:'object',additionalProperties:false,required:['name','trelloBoard'],properties:{
      name:{type:'string',minLength:1,maxLength:120},trelloBoard:{type:'string',minLength:8,maxLength:300},
      github:{anyOf:[{type:'null'},{type:'object',additionalProperties:false,required:['owner','repository','branch'],properties:{owner:{type:'string',minLength:1,maxLength:100},repository:{type:'string',minLength:1,maxLength:100},branch:{type:'string',minLength:1,maxLength:200}}}]},
    }}},
    onRequest:[app.csrfProtection],config:{rateLimit:{max:5,timeWindow:'1 minute'}},
  },async(request,reply)=>{
    const user=await requireUser(request,reply);if(!user)return reply;
    try{return reply.code(201).send(await createProject(options.database as Parameters<typeof createProject>[0],user,request.body,projectSources()));}
    catch(error){return projectFailure(error,request,reply);}
  });
  if(options.notifications)registerNotificationRoutes(app,options.notifications,requireUser,repository);
  if (options.trello) registerTrelloRoutes(app, options.trello, requireUser, repository);
  if (options.supervision) registerSupervisionRoutes(app, options.supervision, requireUser, repository);
  if (options.chatgpt) registerChatGPTRoutes(app, options.chatgpt, requireUser, repository);
  if (options.ollama) registerOllamaRoutes(app, options.ollama, requireUser, repository);
  if (options.proposals) registerProposalRoutes(app, options.proposals, requireUser, repository);
  if (options.executions) registerExecutionRoutes(app, options.executions, requireUser, repository);
  if (options.coverage) registerCoverageRoutes(app, options.coverage, requireUser, repository);
  if (options.codeReview) registerCodeReviewRoutes(app, options.codeReview, requireUser, repository);
  if (options.reports) registerReportRoutes(app, options.reports, requireUser, repository);
  if (options.operations) registerOperationRoutes(app, options.operations, requireUser, repository);
  if (options.alertSuggestions) registerSuggestionRoutes(app, options.alertSuggestions, requireUser, repository);
  if (options.publications) registerPublicationRoutes(app, options.publications, requireUser, repository);

  const loginSchema = {
    body: {
      type: 'object', additionalProperties: false, required: ['login', 'password'],
      properties: { login: { type: 'string', minLength: 3, maxLength: 64, pattern: '^[a-zA-Z0-9][a-zA-Z0-9._-]*$' }, password: { type: 'string', minLength: 1, maxLength: 128 } },
    },
  } as const;

  app.get('/session', sessionView);
  app.post<{ Body: { login: string; password: string } }>('/session/login', {
    schema: loginSchema,
    onRequest: [app.csrfProtection],
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const user = await repository.findUser(request.body.login.toLowerCase());
    const valid = await verifyPassword(user?.password_hash ?? dummyHash, request.body.password);
    const projectId = user ? (await repository.projectForUser(user.id))?.id : await repository.defaultProjectId();
    if (!user?.active || !valid || !projectId) {
      const auditProjectId = projectId ?? await repository.defaultProjectId();
      if (auditProjectId) await repository.audit(auditProjectId, null, 'auth.login', 'denied', 'session');
      return reply.code(401).send({ code: 'INVALID_CREDENTIALS', message: 'Usuario o contraseña incorrectos.', requestId: request.id });
    }
    await request.session.regenerate();
    request.session.userId = user.id;
    request.session.authVersion = user.auth_version;
    request.session.authenticatedAt = Date.now();
    await repository.audit(projectId, user.id, 'auth.login', 'succeeded', 'session');
    const view = await sessionView(request, reply);
    await request.session.save();
    return view;
  });

  app.post('/session/logout', { onRequest: [app.csrfProtection] }, async (request, reply) => {
    options.chatgpt?.connections.disconnectSession(request.session.sessionId);
    const user = await currentUser(request);
    if (user) {
      const project = await repository.projectForUser(user.id);
      if (project) await repository.audit(project.id, user.id, 'auth.logout', 'succeeded', 'session');
    }
    await request.session.destroy();
    reply.clearCookie('dpa_session', { path: '/', httpOnly: true, sameSite: 'lax', secure: options.secureCookies });
    return reply.code(204).send();
  });

  app.get('/projects/current', async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return reply;
    const project = await repository.projectForUser(user.id);
    if (!project) return reply.code(403).send({ code: 'NO_MEMBERSHIP', message: 'No tienes acceso a este proyecto.', requestId: request.id });
    return project;
  });

  app.get<{ Params: { projectId: string } }>('/projects/:projectId/members', {
    schema: { params: { type: 'object', required: ['projectId'], properties: { projectId: { type: 'string', format: 'uuid' } } } },
  }, async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return reply;
    const project = await repository.projectForUser(user.id, request.params.projectId);
    if (!project) return reply.code(404).send({ code: 'NOT_FOUND', message: 'No se encontró el recurso solicitado.', requestId: request.id });
    if (project.role !== 'manager') {
      await repository.audit(project.id, user.id, 'auth.members.read', 'denied', project.id);
      return reply.code(403).send({ code: 'FORBIDDEN', message: 'Esta operación requiere permisos de gestor.', requestId: request.id });
    }
    return { members: await repository.members(project.id) };
  });

  const projectParams = { type: 'object', required: ['projectId'], properties: { projectId: { type: 'string', format: 'uuid' } } };
  app.get<{ Params: { projectId: string } }>('/projects/:projectId/ai-preference', { schema: { params: projectParams } }, async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return reply;
    const project = await repository.projectForUser(user.id, request.params.projectId);
    if (!project) return reply.code(404).send({ code: 'NOT_FOUND', message: 'No se encontró el recurso solicitado.', requestId: request.id });
    return { preference: await readAiPreference(options.database, project.id) };
  });
  app.put<{ Params: { projectId: string }; Body: { model: string; reasoningEffort: ReasoningEffort | null; dataConsent: boolean } }>('/projects/:projectId/ai-preference', {
    schema: { params: projectParams, body: { type: 'object', additionalProperties: false, required: ['model', 'reasoningEffort', 'dataConsent'], properties: {
      model: { type: 'string', minLength: 1, maxLength: 100 }, reasoningEffort: { anyOf: [{ type: 'null' }, { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max'] }] }, dataConsent: { type: 'boolean' } } } },
    onRequest: [app.csrfProtection],
  }, async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return reply;
    const project = await repository.projectForUser(user.id, request.params.projectId);
    if (!project) return reply.code(404).send({ code: 'NOT_FOUND', message: 'No se encontró el recurso solicitado.', requestId: request.id });
    if (project.role !== 'manager') {
      await repository.audit(project.id, user.id, 'project.ai_preference', 'denied', project.id);
      return reply.code(403).send({ code: 'FORBIDDEN', message: 'Esta operación requiere permisos de gestor.', requestId: request.id });
    }
    const preference = await saveAiPreference(options.database, project.id, user.id, request.body);
    await repository.audit(project.id, user.id, 'project.ai_preference', 'succeeded', project.id);
    return { preference };
  });

  app.put<{ Params: { projectId: string; userId: string }; Body: { trelloMemberId: string | null } }>('/projects/:projectId/members/:userId/trello-member', {
    schema: {
      params: { type: 'object', required: ['projectId', 'userId'], properties: { projectId: { type: 'string', format: 'uuid' }, userId: { type: 'string', format: 'uuid' } } },
      body: { type: 'object', additionalProperties: false, required: ['trelloMemberId'], properties: { trelloMemberId: { anyOf: [{ type: 'null' }, { type: 'string', pattern: '^[a-f0-9]{24}$' }] } } },
    },
    onRequest: [app.csrfProtection],
  }, async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return reply;
    const project = await repository.projectForUser(user.id, request.params.projectId);
    if (!project) return reply.code(404).send({ code: 'NOT_FOUND', message: 'No se encontró el recurso solicitado.', requestId: request.id });
    const forbidden = async () => {
      await repository.audit(project.id, user.id, 'auth.members.trello', 'denied', request.params.userId);
      return reply.code(403).send({ code: 'FORBIDDEN', message: 'Esta operación requiere permisos de gestor.', requestId: request.id });
    };
    if (project.role !== 'manager') return forbidden();
    try {
      return { members: await repository.setTrelloMemberId(project.id, user, request.params.userId, request.body.trelloMemberId) };
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === 'FORBIDDEN') return forbidden();
      if (code === 'NOT_FOUND') return reply.code(404).send({ code, message: 'No se encontró el integrante.', requestId: request.id });
      throw error;
    }
  });
}
