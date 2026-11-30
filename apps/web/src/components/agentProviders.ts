import type {AiPreference,OllamaOverview,ProviderOverview} from '@dev-project-agent/contracts';

export async function readAgentProviders(prefix:string,signal?:AbortSignal):Promise<ProviderOverview> {
  const [remote,local,stored]=await Promise.all([
    fetch(prefix+'/chatgpt',signal?{signal}:{}),
    fetch(prefix+'/ollama',signal?{signal}:{}),
    fetch(prefix+'/ai-preference',signal?{signal}:{}).then(response=>response.ok?response.json() as Promise<{preference:AiPreference|null}>:null).catch(()=>null),
  ]);
  if(!remote.ok)throw new Error('No se pudieron consultar los proveedores.');
  const chatgpt=await remote.json() as ProviderOverview;
  const ollama=local.ok?await local.json() as OllamaOverview:null;
  const models=[...chatgpt.connection.models.filter(model=>!model.slug.startsWith('ollama:')).map(model=>({...model,displayName:'ChatGPT · '+model.displayName})),
    ...(ollama?.connection.status==='connected'?ollama.connection.models.filter(model=>('ollama:'+model.name).length<=100).map(model=>({slug:'ollama:'+model.name,displayName:'Ollama · '+model.name})):[])];
  // The project's default goes first so screens that preselect the first model start with it.
  const preference=stored?.preference&&models.some(model=>model.slug===stored.preference!.model)?stored.preference:null;
  if(preference)models.sort((left,right)=>Number(right.slug===preference.model)-Number(left.slug===preference.model));
  return {...chatgpt,preference,connection:{...chatgpt.connection,models,status:models.length?'connected':'disconnected'}};
}

export const providerDestination=(model:string|null|undefined)=>!model?'el proveedor seleccionado':model.startsWith('ollama:')?'Ollama configurado en el servidor':'ChatGPT (consume uso de tu plan)';
