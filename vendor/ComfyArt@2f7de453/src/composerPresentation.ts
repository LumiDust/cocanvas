interface ProviderLabelSource { id: string; label: string; model_options?: {value:string;label:string}[]; models?: string[] }
interface PickerWords { choose:string; defaultModel:string; savedModel:string; model:string }

/** Display copy only: never changes a provider id, saved model or native default. */
export function agentPickerPresentation(provider: ProviderLabelSource | undefined, selectedModel: string, words: PickerWords) {
  const fullName = provider?.label || words.choose
  const agent = provider?.id === 'dsh-workbench' ? 'DSH' : fullName
  const selected = provider?.model_options?.find(option => option.value === selectedModel)?.label
    ?? provider?.models?.find(value => value === selectedModel)
  const model = selectedModel ? selected || words.savedModel : words.defaultModel
  return {agent,model,detail:fullName + '\n' + words.model + '：' + model}
}
