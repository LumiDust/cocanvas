import { atom } from 'tldraw'
import { DEFAULT_TURN_POLICY, TURN_POLICIES, type TurnPolicyId } from './turnPolicy'
import { readLocal, writeLocal } from './localPrefs'

const KEY = 'comfyart.turnPolicy'
function stored(): TurnPolicyId {
  const value = readLocal(KEY)
  return TURN_POLICIES.some(p => p.id === value) ? value as TurnPolicyId : DEFAULT_TURN_POLICY
}
export const turnPolicyAtom = atom<TurnPolicyId>('turn policy', stored())
export function setTurnPolicy(id: TurnPolicyId) { turnPolicyAtom.set(id); writeLocal(KEY, id) }
