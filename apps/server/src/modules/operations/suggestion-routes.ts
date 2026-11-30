import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import type {ReasoningEffort} from '@dev-project-agent/contracts';
import type {AuthRepository,AuthUser} from '../auth/repository.js';
import type {AlertSuggestions,OptionId} from './suggestions.js';
import {prepareAcceptanceProposal} from '../tracking/acceptances.js';

const messages:Record<string,string>={
  NOT_FOUND:'No se encontró la alerta.',FORBIDDEN:'Esta acción requiere al gestor del proyecto.',
  UNSUPPORTED_ALERT:'Por ahora las sugerencias están disponibles para alertas de vencimiento.',
  CONFLICT:'La alerta cambió o ya se resolvió. Actualiza la pantalla y vuelve a pedir la sugerencia.',
  SOURCE_CHANGED:'La última lectura de Trello ya no está vigente o la tarjeta cambió. Ve a Operación, pulsa «Actualizar todo y analizar» y vuelve a intentarlo.',
  NO_SOURCE:'Falta la lectura que originó la alerta. Actualiza las fuentes.',
  MISSING_VALUE:'Indica una fecha y hora de vencimiento futura.',INVALID_REQUEST:'La alternativa seleccionada no admite esta acción.',
  INVALID_SUGGESTION:'El modelo devolvió una sugerencia fuera del formato permitido. No se guardó; puedes reintentar o elegir otra alternativa.',
  NO_CHANGE:'Trello ya tiene ese valor; no hace falta una propuesta.',BLOCKING_CHECK:'La actividad tiene una etiqueta de bloqueo; resuélvela antes de marcarla como completada.',
  INVALID_TARGET_DATE:'La fecha propuesta no es válida para esta actividad.',INVALID_SCOPE:'El cambio queda fuera del alcance permitido.',
  USAGE_LIMIT:'El proveedor alcanzó su límite de uso. Espera o revisa tu plan; no se cambió de proveedor.',
  CONNECTION_REQUIRED:'Conecta el proveedor en Configuración.',AUTHORIZATION_EXPIRED:'La autorización del proveedor venció; vuelve a conectarlo.',
  MODEL_NOT_AVAILABLE:'El modelo seleccionado no está disponible. Selecciona otro.',
};
const status:Record<string,number>={NOT_FOUND:404,FORBIDDEN:403,UNSUPPORTED_ALERT:400,MISSING_VALUE:400,INVALID_REQUEST:400,USAGE_LIMIT:429};

export function registerSuggestionRoutes(app:FastifyInstance,service:AlertSuggestions,requireUser:(request:FastifyRequest,reply:FastifyReply)=>Promise<AuthUser|null>,repository:AuthRepository) {
  const root='/projects/:projectId/alerts/:id/suggestion';
  const params={type:'object',additionalProperties:false,required:['projectId','id'],properties:{projectId:{type:'string',format:'uuid'},id:{type:'string',format:'uuid'}}};
  const hash={type:'string',pattern:'^[a-f0-9]{64}$'},model={type:'string',minLength:1,maxLength:100,pattern:'^[a-zA-Z0-9_./:-]+$'},effort={type:'string',enum:['low','medium','high','xhigh','max']};
  const mutation={onRequest:[app.csrfProtection],config:{rateLimit:{max:10,timeWindow:'1 minute'}}};
  type Params={projectId:string;id:string};
  async function access(request:FastifyRequest<{Params:Params}>,reply:FastifyReply,manager=false) {
    const actor=await requireUser(request,reply);if(!actor)return null;
    const project=await repository.projectForUser(actor.id,request.params.projectId);
    if(!project){reply.code(404).send({code:'NOT_FOUND',message:messages.NOT_FOUND});return null;}
    if(manager&&!project.canManageProject){reply.code(403).send({code:'FORBIDDEN',message:messages.FORBIDDEN});return null;}
    return {actor,binding:{projectId:project.id,userId:actor.id,authVersion:actor.auth_version,sessionId:request.session.sessionId}};
  }
  const failure=(error:unknown,reply:FastifyReply)=>{
    const code=error&&typeof error==='object'&&'code' in error?String(error.code):'UNAVAILABLE';
    return reply.code(status[code]??409).send({code:messages[code]?code:'UNAVAILABLE',message:messages[code]??'No se pudo completar la sugerencia. Consulta el estado de la alerta antes de reintentar.'});
  };
  app.get<{Params:Params}>(root,{schema:{params}},async(request,reply)=>{
    const context=await access(request,reply);if(!context)return reply;
    try{return await service.current(context.binding.projectId,request.params.id);}catch(error){return failure(error,reply);}
  });
  app.post<{Params:Params;Body:{expectedSourceHash:string;model:string;reasoningEffort?:ReasoningEffort;consent:true}}>(root,{...mutation,schema:{params,body:{type:'object',additionalProperties:false,required:['expectedSourceHash','model','consent'],properties:{expectedSourceHash:hash,model,reasoningEffort:effort,consent:{const:true}}}}},async(request,reply)=>{
    const context=await access(request,reply,true);if(!context)return reply;
    try{return await service.explain(context.binding,context.actor,request.params.id,request.body.expectedSourceHash,request.body.model,request.body.reasoningEffort??null);}catch(error){return failure(error,reply);}
  });
  app.post<{Params:Params;Body:{expectedSourceHash:string;optionId:OptionId;requestedDue?:string;model:string;reasoningEffort?:ReasoningEffort;requestKey:string}}>(root+'/proposal',{...mutation,schema:{params,body:{type:'object',additionalProperties:false,required:['expectedSourceHash','optionId','model','requestKey'],properties:{expectedSourceHash:hash,optionId:{type:'string',enum:['dates','state','members']},requestedDue:{type:'string',format:'date-time'},model,reasoningEffort:effort,requestKey:{type:'string',format:'uuid'}}}}},async(request,reply)=>{
    const context=await access(request,reply,true);if(!context)return reply;
    try{return reply.code(202).send(await service.prepare(context.binding,context.actor,request.params.id,request.body));}catch(error){return failure(error,reply);}
  });
  app.post<{Params:Params;Body:{expectedSourceHash:string;model:string;reasoningEffort?:ReasoningEffort;requestKey:string}}>('/projects/:projectId/items/:id/acceptance-proposal',{...mutation,schema:{params:{...params,properties:{...params.properties,id:{type:'string',pattern:'^[a-f0-9]{24}$'}}},body:{type:'object',additionalProperties:false,required:['expectedSourceHash','model','requestKey'],properties:{expectedSourceHash:hash,model,reasoningEffort:effort,requestKey:{type:'string',format:'uuid'}}}}},async(request,reply)=>{
    const context=await access(request,reply,true);if(!context)return reply;
    try{return reply.code(202).send(await prepareAcceptanceProposal(service.database,service.proposals,context.binding,context.actor,request.params.id,request.body));}catch(error){return failure(error,reply);}
  });
}
