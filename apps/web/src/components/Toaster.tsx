import {useEffect,useState} from 'react';

type ToastKind='success'|'error'|'info';
type ToastItem={id:number;kind:ToastKind;message:string};
const listeners=new Set<(item:ToastItem)=>void>();
let sequence=0;

export function toast(kind:ToastKind,message:string) {
  const item={id:++sequence,kind,message};
  for(const listener of listeners)listener(item);
}

const icons:Record<ToastKind,string>={
  success:'M9 12l2 2 4-4 M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z',
  error:'M12 9v4 M12 17h.01 M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z',
  info:'M12 16v-4 M12 8h.01 M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z',
};

export function Toaster() {
  const [items,setItems]=useState<ToastItem[]>([]);
  useEffect(()=>{
    const add=(item:ToastItem)=>{
      setItems(current=>[...current.slice(-3),item]);
      // Errors stay longer so the manager can read the corrective action.
      window.setTimeout(()=>setItems(current=>current.filter(row=>row.id!==item.id)),item.kind==='error'?8000:4500);
    };
    listeners.add(add);return()=>{listeners.delete(add);};
  },[]);
  return <div className="toast-region" aria-live="polite">
    {items.map(item=><div key={item.id} className={`toast toast-${item.kind}`} role={item.kind==='error'?'alert':'status'}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icons[item.kind]}/></svg>
      <span>{item.message}</span>
      <button type="button" aria-label="Cerrar aviso" onClick={()=>setItems(current=>current.filter(row=>row.id!==item.id))}>×</button>
    </div>)}
  </div>;
}
