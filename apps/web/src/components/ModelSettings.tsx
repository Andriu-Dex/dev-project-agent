import { useEffect, useRef, useState } from 'react';
import type { ProviderOverview, ReasoningEffort } from '@dev-project-agent/contracts';
import { AgentModelSelect } from './AgentModelSelect';
import { ReasoningSelect, effortLabels } from './ReasoningSelect';
import { navigate } from './Workspace';

// Uses the project's default model and only shows the selectors when the user asks to change it for one action.
export function ModelSettings({ id, providers, model, effort, onModel, onEffort, disabled = false }: {
  id: string;
  providers: ProviderOverview | null;
  model: string;
  effort: ReasoningEffort | '';
  onModel: (value: string) => void;
  onEffort: (value: ReasoningEffort | '') => void;
  disabled?: boolean;
}) {
  const models = providers?.connection.models ?? [], preference = providers?.preference ?? null;
  const [customizing, setCustomizing] = useState(false);
  const applied = useRef(false);
  useEffect(() => {
    if (!preference || applied.current) return;
    applied.current = true;
    if (!model || model === preference.model) { onModel(preference.model); onEffort(preference.reasoningEffort ?? ''); }
  }, [preference?.model]);
  const usesDefault = !!preference && model === preference.model && effort === (preference.reasoningEffort ?? '');
  if (usesDefault && !customizing) {
    const name = models.find(item => item.slug === model)?.displayName ?? model;
    return (
      <div className="model-in-use">
        <span>Modelo del proyecto: <strong>{name}</strong>{preference.reasoningEffort ? ` · razonamiento ${effortLabels[preference.reasoningEffort].toLowerCase()}` : ''}</span>
        <button type="button" className="assistant-text-button" disabled={disabled} onClick={() => setCustomizing(true)}>Usar otro en esta acción</button>
      </div>
    );
  }
  return (
    <div className="model-settings">
      <AgentModelSelect id={id} models={models} value={model} disabled={disabled} onChange={value => { onModel(value); onEffort(''); }} />
      <ReasoningSelect id={id + '-effort'} model={models.find(item => item.slug === model)} value={effort} onChange={onEffort} disabled={disabled} />
      {preference
        ? <button type="button" className="assistant-text-button" disabled={disabled} onClick={() => { onModel(preference.model); onEffort(preference.reasoningEffort ?? ''); setCustomizing(false); }}>Volver al modelo del proyecto</button>
        : <p className="muted">Para no elegirlo cada vez, define el modelo del proyecto en <button type="button" className="assistant-text-button" onClick={() => navigate('settings')}>Configuración → Integraciones IA</button>.</p>}
    </div>
  );
}
