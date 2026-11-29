export type TurnPolicyId = 'direct' | 'plan' | 'deep'
export interface TurnPolicy { id: TurnPolicyId; labelKey: string; hintKey: string; instruction: string }

/** Operating presets for routine CoCanvas requests; instructions travel invisibly with the turn. */
export const TURN_POLICIES: TurnPolicy[] = [
  { id: 'direct', labelKey: 'turnPolicy.direct', hintKey: 'turnPolicy.directHint',
    instruction: '共绘执行约定（直接执行）：按用户本轮明确目标走最短路径。对启动服务、打开页面、查看状态等例行任务，必要时一次状态探测，执行，再验证一次结果；达到目标即停止，用一到三句话汇报。不要先读文档、遍历目录、翻阅日志/缓存/历史，不做重复检查或预先审计；不要自行扩展为统计资源、修改代码、安装依赖、添加测试或长篇规划。只有实际失败或用户明确要求时才做针对性排查；复杂需求按实际需要处理，不硬套例行步骤。' },
  { id: 'plan', labelKey: 'turnPolicy.plan', hintKey: 'turnPolicy.planHint',
    instruction: '共绘执行约定（先确认）：先用不超过三行说明将要做什么、会影响哪些服务或文件，等用户确认后再执行。确认前不要运行修改性命令。' },
  { id: 'deep', labelKey: 'turnPolicy.deep', hintKey: 'turnPolicy.deepHint',
    instruction: '共绘执行约定（深入排查）：允许全面检查日志、配置与历史，说明证据与结论；仍然避免与问题无关的重复扫描。' },
]
export const DEFAULT_TURN_POLICY: TurnPolicyId = 'direct'
export function policyOf(id: TurnPolicyId): TurnPolicy { return TURN_POLICIES.find(p => p.id === id) ?? TURN_POLICIES[0] }
/** The policy travels in the existing invisible provider context, ahead of reference notes. */
export function composeTurnContext(id: TurnPolicyId, extra = '') { return [policyOf(id).instruction, extra.trim()].filter(Boolean).join("\n\n") }
