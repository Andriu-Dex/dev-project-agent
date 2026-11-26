import { useEffect, useState } from 'react';
import type {WorkspacePage} from './Workspace';

interface Workflow {
  id: string;
  status: 'running'|'succeeded'|'blocked'|'cancelled';
  error_code: string|null;
  updated_at: string;
  steps: {kind:'sync'|'baseline'|'summary'|'report';label:string;status:'pending'|'running'|'succeeded'|'blocked';jobId?:string;output?:string}[];
}
const states={running:'En curso',succeeded:'Completada',blocked:'Requiere revisión',cancelled:'Pasos siguientes detenidos'};
export function AssistantActivity({root,csrfToken,canManage,refresh,onNavigate}:{root:string;csrfToken:string;canManage:boolean;refresh:number;onNavigate:(section:WorkspacePage)=>void}) {
  const [runs,setRuns]=useState<Workflow[]>([]),[notice,setNotice]=useState(''),[stopping,setStopping]=useState<string|null>(null),[busy,setBusy]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    const load=async()=>{try {
      const response=await fetch(root+'/assistant/workflows',{signal:controller.signal});
      if(response.status===404) return;
      if(!response.ok) throw new Error();
      const data=await response.json();
      if(!controller.signal.aborted) {setRuns(data.workflows);setNotice('');}
    }catch {if(!controller.signal.aborted) setNotice('No se pudo consultar el estado de las secuencias. Actualiza antes de volver a iniciarlas.');}};
    void load(); const timer=setInterval(()=>void load(),5000);
    return ()=>{controller.abort();clearInterval(timer);};
  },[root,refresh]);
  async function stop(id:string) {
    setBusy(true);
    try {
      const response=await fetch(root+'/assistant/workflows/cancel',{method:'POST',headers:{'Content-Type':'application/json','x-csrf-token':csrfToken},body:JSON.stringify({id})});
      if(!response.ok) throw new Error();
      const run=await response.json();setRuns(old=>old.map(row=>row.id===run.id?run:row));setStopping(null);
    }catch {setNotice('No se pudo confirmar la detención. Consulta el estado antes de reintentar.');}
    finally {setBusy(false);}
  }
  if(!runs.length && !notice) return null;
  return <section className="assistant-workflows" aria-label="Secuencias de tu conversación"><h3>Tus secuencias</h3>{notice && <p role="status">{notice}</p>}{runs.map(run=><article className="assistant-workflow" key={run.id}>
    <strong>{states[run.status]}</strong><small>Última comprobación: {new Date(run.updated_at).toLocaleString('es-EC')}</small>
    <ol>{run.steps.map(step=><li key={step.kind} className={'assistant-step is-'+step.status}><span aria-hidden="true">{step.status==='succeeded'?'✓':step.status==='running'?'◷':step.status==='blocked'?'!':'○'}</span><div><strong>{step.label}</strong><small>{step.status==='blocked'?'Requiere revisión':step.status==='pending'?(run.status==='cancelled'?'No se iniciará':'Pendiente'):step.status==='succeeded'?'Completado':'Trabajo registrado'}</small>{step.output && <p>{step.output}</p>}{step.jobId && <button className="assistant-text-button" onClick={()=>onNavigate(step.kind==='report'?'reports':'operations')}>Ver resultado e historial</button>}</div></li>)}</ol>
    {run.status==='blocked' && <p role="status">{run.error_code==='FORBIDDEN'?'La autorización cambió. La secuencia no continuará.':'Se detuvo la secuencia. Revisa el trabajo y sus fuentes; no se repetirá automáticamente.'}</p>}
    {run.status==='running' && <progress aria-label="Secuencia en curso; avance interno del trabajo desconocido"/>}
    {canManage && ['running','blocked'].includes(run.status) && (stopping===run.id?<div className="assistant-stop-confirm"><p>Detendrás los pasos siguientes. El trabajo ya registrado puede finalizar y emitir los avisos que tengas configurados.</p><button className="secondary-button" disabled={busy} onClick={()=>void stop(run.id)}>Confirmar detención</button><button className="assistant-text-button" disabled={busy} onClick={()=>setStopping(null)}>Volver</button></div>:<button className="assistant-text-button" onClick={()=>setStopping(run.id)}>Detener pasos siguientes</button>)}
  </article>)}</section>;
}
