interface GeneratorCandidate { id:string; available?:boolean }
/** Creating an editable card is separate from submitting a runnable workflow. */
export function chooseGeneratorWorkflow(requested:string|undefined,candidates:readonly GeneratorCandidate[],suggested:string|undefined):string|undefined {
 return requested || candidates.find(model=>model.available===true)?.id || suggested || candidates[0]?.id
}
