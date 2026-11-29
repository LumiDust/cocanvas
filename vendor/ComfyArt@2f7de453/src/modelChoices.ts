interface ModelChoice { id:string;label:string;desc:string;files:string[] }
/** Inventory files are not workflow ids; group only runnable choices supplied by the caller. */
export function groupModelChoices<T extends ModelChoice>(models: readonly T[], available: (id:string)=>boolean, query='') {
  const needle=query.trim().normalize('NFKC').toLocaleLowerCase()
  const matches=models.filter(model=>!needle||[model.label,model.desc,...model.files].join(' ').normalize('NFKC').toLocaleLowerCase().includes(needle))
  return {available:matches.filter(model=>available(model.id)),unavailable:matches.filter(model=>!available(model.id))}
}
