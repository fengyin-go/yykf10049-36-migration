/**
 * 回网同步：旧版文本条数 → 保留原文的结构化数量。
 *
 * 本文件是纯领域逻辑（不依赖 Vue / localStorage），负责：
 *  1. 解析旧原文：纯数字（含前导零，如 "007"）→ 实际数值 7；
 *     无法解释的旧值（如 "待核"）→ 保持待核，绝不落成 0 或已核对。
 *  2. 第一次迁移：生成结构化数量草稿与「同步计数交接凭证」。
 *  3. 迟到的旧版标签确认：按原批身份精确承接，与第一次迁移并发时
 *     由服务层的锁 + revision CAS 串行化，最终确认只有一个槽位。
 *  4. 流转链条核对实收、退回待核（保留首次退回的旧原文依据）、补齐数量、
 *     新版经办复核签认。
 *
 * 所有状态变迁都返回新的 BatchLedger，由 migration-service 负责落盘与镜像。
 */

export const PENDING_TEXT = '待核'

export type ParseResult =
  | { kind: 'numeric'; raw: string; trimmed: string; value: number; leadingZero: boolean }
  | { kind: 'pending'; raw: string; trimmed: string; reason: string }

/**
 * 解析旧版「同步条数」原文。
 * - 只接受整段纯数字（允许首尾空白）；"007" 解析为 7，同时原文 "007" 原样保留。
 * - "待核"、""、"7条"、"约7" 等一律判为待核，调用方不得把 value 当 0 使用。
 */
export function parseLegacyCount(input: unknown): ParseResult {
  const raw = input === null || input === undefined ? '' : String(input)
  const trimmed = raw.trim()
  if (/^[0-9]+$/.test(trimmed)) {
    const value = Number.parseInt(trimmed, 10)
    return {
      kind: 'numeric',
      raw,
      trimmed,
      value,
      leadingZero: trimmed.length > 1 && trimmed.startsWith('0'),
    }
  }
  const reason =
    trimmed === ''
      ? '旧版条数原文为空，无法解析为数量'
      : `旧原文「${trimmed}」不是纯数字，无法解析为数量，保留原字段并标记待核`
  return { kind: 'pending', raw, trimmed, reason }
}

export type CountState = '未迁移' | '已解析' | '待核' | '已补录'
export type MigrationPhase = 'none' | 'draft' | 'signed'

export interface CountCredential {
  /** 交接凭证号，稳定且可在流转链条引用 */
  credentialNo: string
  /** 凭证类型：同步计数交接凭证 */
  kind: 'sync-count-handover'
  batchKey: string
  batchCode: string
  /** 凭证上保留的旧原文，如 "007" */
  rawCount: string
  /** 结构化核对数量；待核且未补齐时为 null（禁止按 0 核对） */
  countValue: number | null
  /** 凭证核对结论，如「原007，交接按 7 核对」 */
  conclusion: string
  status: '可核对' | '待核' | '已补录可核对'
  issuedAt: string
}

export type LegacyInheritance =
  | { status: 'none' }
  | {
      status: 'received'
      labelId: string
      labelCode: string
      rawCount: string
      confirmedAt: string
    }
  | {
      status: 'inherited-draft'
      labelId: string
      labelCode: string
      rawCount: string
      countValue: number
      at: string
      note: string
    }
  | {
      status: 'reconfirm-required'
      labelId: string
      labelCode: string
      rawCount: string
      at: string
      reason: string
    }

export interface LedgerEvent {
  seq: number
  at: string
  type:
    | 'migration-draft'
    | 'legacy-confirm-received'
    | 'legacy-inherited'
    | 'legacy-reconfirm'
    | 'supplement-count'
    | 'chain-return'
    | 'chain-reconcile'
    | 'new-sign'
    | 'duplicate-ignored'
  source: string
  detail: string
}

export interface ReturnRecord {
  seq: number
  at: string
  actor: string
  action: '退回待核'
  reason: string
  /** 首次退回时使用的旧原文依据，永久保留 */
  basisRaw: string
  basisText: string
}

export interface TodoItem {
  id: string
  at: string
  source: 'chain' | 'migration' | 'legacy'
  text: string
  done: boolean
}

export interface FinalConfirmation {
  source: 'new-sign'
  actor: string
  at: string
  countValue: number
  credentialNo: string
}

export interface Reconciliation {
  status: 'none' | 'returned' | 'matched' | 'mismatch'
  actualReceived: number | null
  expectedValue: number | null
  chainRef: string | null
  checkedAt: string | null
  message: string
}

export interface BatchLedger {
  batchKey: string
  batchCode: string
  /** 旧版原文字段，永不被迁移覆盖 */
  rawCount: string
  parseKind: 'numeric' | 'pending'
  parsedValue: number | null
  parseReason: string
  /** 结构化数量：纯数字迁移得到，或经办补齐得到；待核未补齐时为 null */
  structuredValue: number | null
  structuredSource: 'legacy-numeric' | 'operator-supplement' | null
  countState: CountState
  phase: MigrationPhase
  migratedAt: string | null
  credential: CountCredential | null
  legacy: LegacyInheritance
  final: FinalConfirmation | null
  reconciliation: Reconciliation
  returns: ReturnRecord[]
  todos: TodoItem[]
  events: LedgerEvent[]
  /** 乐观版本号：每次提交 +1，配合服务层锁做 CAS */
  revision: number
}

export interface LedgerData {
  version: 1
  batches: Record<string, BatchLedger>
}

export type OpCode =
  | 'OK'
  | 'ALREADY_MIGRATED'
  | 'BATCH_NOT_FOUND'
  | 'COUNT_PENDING'
  | 'ALREADY_FINALIZED'
  | 'ALREADY_RETURNED'
  | 'INVALID_COUNT'
  | 'LEGACY_MISMATCH'
  | 'DUPLICATE_LEGACY'

export interface OpResult {
  ok: boolean
  code: OpCode
  message: string
}

export const OK: OpResult = { ok: true, code: 'OK', message: '' }

export function slugify(text: string): string {
  return text
    .trim()
    .replace(/[^A-Za-z0-9一-龥]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'BATCH'
}

export function credentialNoFor(batchCode: string): string {
  return `HZ-${slugify(batchCode)}`
}

function pushEvent(ledger: BatchLedger, event: Omit<LedgerEvent, 'seq' | 'at'> & { at?: string }): void {
  ledger.events.push({
    seq: ledger.events.length + 1,
    at: event.at ?? new Date().toISOString(),
    type: event.type,
    source: event.source,
    detail: event.detail,
  })
}

function addTodo(ledger: BatchLedger, source: TodoItem['source'], text: string, at: string): void {
  ledger.todos.push({
    id: `TODO-${ledger.todos.length + 1}-${ledger.revision}`,
    at,
    source,
    text,
    done: false,
  })
}

/** 由 sync 行的旧字段建立空台账（尚未迁移）。 */
export function createBatchFromRow(
  row: Record<string, unknown>,
  now: string,
  batchKey?: string,
): BatchLedger {
  const legacyCode = String(row['同步批次'] ?? '').trim()
  const aliasKey = String(row['批次键'] ?? '').trim()
  const key = (batchKey && batchKey.trim()) || legacyCode || aliasKey || `BATCH-${Date.now()}`
  const batchCode = legacyCode || key
  const parsed = parseLegacyCount(row['同步条数'])
  return {
    batchKey: key,
    batchCode,
    rawCount: parsed.raw,
    parseKind: parsed.kind,
    parsedValue: parsed.kind === 'numeric' ? parsed.value : null,
    parseReason: parsed.kind === 'pending' ? parsed.reason : '',
    structuredValue: null,
    structuredSource: null,
    countState: '未迁移',
    phase: 'none',
    migratedAt: null,
    credential: null,
    legacy: { status: 'none' },
    final: null,
    reconciliation: {
      status: 'none',
      actualReceived: null,
      expectedValue: null,
      chainRef: null,
      checkedAt: null,
      message: '尚未在流转链条核对',
    },
    returns: [],
    todos: [],
    events: [],
    revision: 0,
  }
}

function buildCredential(ledger: BatchLedger, now: string): CountCredential {
  const no = credentialNoFor(ledger.batchCode)
  if (ledger.structuredValue !== null) {
    return {
      credentialNo: no,
      kind: 'sync-count-handover',
      batchKey: ledger.batchKey,
      batchCode: ledger.batchCode,
      rawCount: ledger.rawCount,
      countValue: ledger.structuredValue,
      conclusion: `凭证显示原${ledger.rawCount}，交接按 ${ledger.structuredValue} 核对`,
      status: ledger.structuredSource === 'operator-supplement' ? '已补录可核对' : '可核对',
      issuedAt: now,
    }
  }
  return {
    credentialNo: no,
    kind: 'sync-count-handover',
    batchKey: ledger.batchKey,
    batchCode: ledger.batchCode,
    rawCount: ledger.rawCount,
    countValue: null,
    conclusion: `凭证保留原${ledger.rawCount}，数量待核，不得按 0 条核对`,
    status: '待核',
    issuedAt: now,
  }
}

/**
 * 第一次迁移（幂等）。
 * 若旧版标签确认先于迁移到达（ledger.legacy.status==='received'），
 * 迁移时直接把它承接进结构化草稿。
 */
export function migrateBatch(input: BatchLedger, now: string): { ledger: BatchLedger; result: OpResult; changed: boolean } {
  const ledger: BatchLedger = JSON.parse(JSON.stringify(input)) as BatchLedger
  if (ledger.phase !== 'none') {
    return {
      ledger: input,
      changed: false,
      result: { ok: true, code: 'ALREADY_MIGRATED', message: `批次 ${ledger.batchCode} 已完成第一次迁移，结构化表示已保存，不重复迁移` },
    }
  }

  if (ledger.parseKind === 'numeric' && ledger.parsedValue !== null) {
    ledger.structuredValue = ledger.parsedValue
    ledger.structuredSource = 'legacy-numeric'
    ledger.countState = '已解析'
  } else {
    // 无法解释的旧值：保留原文与待核状态，structuredValue 保持 null。
    ledger.structuredValue = null
    ledger.structuredSource = null
    ledger.countState = '待核'
  }
  ledger.phase = 'draft'
  ledger.migratedAt = now
  ledger.credential = buildCredential(ledger, now)
  ledger.revision += 1

  pushEvent(ledger, {
    at: now,
    type: 'migration-draft',
    source: '新版回网同步·第一次迁移',
    detail:
      ledger.structuredValue !== null
        ? `旧原文「${ledger.rawCount}」迁移为结构化数量 ${ledger.structuredValue}（原文保留）；签发同步计数交接凭证 ${ledger.credential.credentialNo}，准备交接`
        : `旧原文「${ledger.rawCount}」无法解析，保留原字段与待核状态；签发待核凭证 ${ledger.credential.credentialNo}，不得计成 0 或已核对`,
  })

  // 旧确认先到：迁移落地时尝试承接。
  if (ledger.legacy.status === 'received') {
    const incoming = ledger.legacy
    const labelParsed = parseLegacyCount(incoming.rawCount)
    if (
      ledger.structuredValue !== null &&
      labelParsed.kind === 'numeric' &&
      labelParsed.value === ledger.structuredValue
    ) {
      ledger.legacy = {
        status: 'inherited-draft',
        labelId: incoming.labelId,
        labelCode: incoming.labelCode,
        rawCount: incoming.rawCount,
        countValue: ledger.structuredValue,
        at: now,
        note: `旧版标签页确认（${incoming.labelCode}）已作为 ${ledger.structuredValue} 条承接进结构化计数草稿`,
      }
      pushEvent(ledger, {
        at: now,
        type: 'legacy-inherited',
        source: '迁移承接旧确认',
        detail: ledger.legacy.note,
      })
      addTodo(ledger, 'legacy', `旧确认 ${incoming.labelCode} 已作为 ${ledger.structuredValue} 条进入结构化计数草稿，待新版经办复核签认`, now)
    } else {
      ledger.legacy = {
        status: 'reconfirm-required',
        labelId: incoming.labelId,
        labelCode: incoming.labelCode,
        rawCount: incoming.rawCount,
        at: now,
        reason: '旧标签确认数量与迁移结构化数量不一致或无法解析，留待新版再确认',
      }
      pushEvent(ledger, {
        at: now,
        type: 'legacy-reconfirm',
        source: '迁移仲裁',
        detail: ledger.legacy.reason,
      })
      addTodo(ledger, 'legacy', `旧确认 ${incoming.labelCode} 待新版再确认：${ledger.legacy.reason}`, now)
    }
  }

  return {
    ledger,
    changed: true,
    result: {
      ok: true,
      code: 'OK',
      message:
        ledger.structuredValue !== null
          ? `迁移完成：旧原文 ${ledger.rawCount} 保留，结构化数量 ${ledger.structuredValue}，凭证 ${ledger.credential.credentialNo} 已签发`
          : `迁移完成：旧原文「${ledger.rawCount}」保留为待核，凭证 ${ledger.credential.credentialNo} 待补齐数量`,
    },
  }
}

export interface LegacyConfirmInput {
  /** 路由用的原批身份；核心仲裁以传入台账的身份为准，不接受它改写批次 */
  batchKey: string
  labelId: string
  labelCode: string
  /** 旧标签页提交的数量原文，如 "007" */
  rawCount: string
  actor?: string
  at?: string
}

/**
 * 接收迟到的旧版标签页确认。
 * 关键约束：只按 batchKey 命中「这一个原批」；结构化表示已保存时，
 * 旧确认只能写入承接/复核记录，绝不能覆盖结构化字段或改写为另一个批。
 */
export function ingestLegacyConfirmation(
  input: BatchLedger,
  claim: LegacyConfirmInput,
): { ledger: BatchLedger; result: OpResult } {
  const now = claim.at ?? new Date().toISOString()
  const ledger: BatchLedger = JSON.parse(JSON.stringify(input)) as BatchLedger

  // 同一条旧标签确认重复到达：幂等忽略，不产生第二个确认。
  if (ledger.legacy.status !== 'none' && ledger.legacy.labelId === claim.labelId) {
    pushEvent(ledger, {
      at: now,
      type: 'duplicate-ignored',
      source: '旧版标签页',
      detail: `标签 ${claim.labelCode} 的旧确认重复到达，按幂等处理，不重复承接`,
    })
    ledger.revision += 1
    return {
      ledger,
      result: { ok: true, code: 'DUPLICATE_LEGACY', message: `标签 ${claim.labelCode} 的旧确认已登记过，未重复处理` },
    }
  }

  pushEvent(ledger, {
    at: now,
    type: 'legacy-confirm-received',
    source: `旧版标签页${claim.actor ? `·${claim.actor}` : ''}`,
    detail: `迟到的旧标签确认到达：标签 ${claim.labelCode}，旧数量原文「${claim.rawCount}」，对应原批 ${ledger.batchCode}`,
  })

  if (ledger.phase === 'none') {
    // 迁移尚未第一次提交：先登记旧确认，迁移时再承接。
    ledger.legacy = {
      status: 'received',
      labelId: claim.labelId,
      labelCode: claim.labelCode,
      rawCount: claim.rawCount,
      confirmedAt: now,
    }
    ledger.revision += 1
    return {
      ledger,
      result: { ok: true, code: 'OK', message: `已登记旧标签确认 ${claim.labelCode}；第一次迁移将按原批承接` },
    }
  }

  // 迁移草稿（或已签认）已保存：用旧确认数量与结构化数量做核对。
  const labelParsed = parseLegacyCount(claim.rawCount)
  const effective = ledger.structuredValue
  if (effective !== null && labelParsed.kind === 'numeric' && labelParsed.value === effective) {
    ledger.legacy = {
      status: 'inherited-draft',
      labelId: claim.labelId,
      labelCode: claim.labelCode,
      rawCount: claim.rawCount,
      countValue: effective,
      at: now,
      note: `旧确认（${claim.labelCode}）已作为 ${effective} 条承接进结构化计数草稿（旧原文 ${claim.rawCount} 解析为 ${labelParsed.value}）`,
    }
    pushEvent(ledger, { at: now, type: 'legacy-inherited', source: '新旧并发仲裁', detail: ledger.legacy.note })
    addTodo(ledger, 'legacy', `旧确认 ${claim.labelCode} 已作为 ${effective} 条进入结构化计数草稿，待经办复核后签认`, now)
    ledger.revision += 1
    return {
      ledger,
      result: { ok: true, code: 'OK', message: `旧确认已按原批 ${ledger.batchCode} 承接为 ${effective} 条；结构化表示未被覆盖` },
    }
  }

  const reason =
    effective === null
      ? `本批结构化数量仍为待核（旧原文「${ledger.rawCount}」），旧标签确认「${claim.rawCount}」无法自动承接`
      : `旧标签确认数量 ${labelParsed.kind === 'numeric' ? labelParsed.value : `「${claim.rawCount}」`} 与结构化数量 ${effective} 不一致`
  ledger.legacy = {
    status: 'reconfirm-required',
    labelId: claim.labelId,
    labelCode: claim.labelCode,
    rawCount: claim.rawCount,
    at: now,
    reason,
  }
  pushEvent(ledger, { at: now, type: 'legacy-reconfirm', source: '新旧并发仲裁', detail: reason })
  addTodo(ledger, 'legacy', `旧确认 ${claim.labelCode} 留待新版再确认：${reason}`, now)
  ledger.revision += 1
  return {
    ledger,
    result: { ok: false, code: 'LEGACY_MISMATCH', message: reason },
  }
}

/** 经办在新版页面复核并签认：全批唯一的最终确认槽位。 */
export function signNewVersion(input: BatchLedger, actor: string, at?: string): { ledger: BatchLedger; result: OpResult } {
  const now = at ?? new Date().toISOString()
  const ledger: BatchLedger = JSON.parse(JSON.stringify(input)) as BatchLedger
  if (ledger.phase === 'none' || !ledger.credential) {
    return { ledger: input, result: { ok: false, code: 'OK', message: '请先执行第一次数量迁移并签发交接凭证' } }
  }
  if (ledger.final) {
    return {
      ledger: input,
      result: { ok: false, code: 'ALREADY_FINALIZED', message: `本批已有唯一最终确认（${ledger.final.at} 由 ${ledger.final.actor} 签认 ${ledger.final.countValue} 条），不能重复最终确认` },
    }
  }
  if (ledger.structuredValue === null) {
    return {
      ledger: input,
      result: { ok: false, code: 'COUNT_PENDING', message: `批次 ${ledger.batchCode} 旧原文「${ledger.rawCount}」仍待核，须先补齐数量再签认，不得按 0 结批` },
    }
  }
  ledger.final = {
    source: 'new-sign',
    actor: actor || '新版经办',
    at: now,
    countValue: ledger.structuredValue,
    credentialNo: ledger.credential.credentialNo,
  }
  ledger.phase = 'signed'
  ledger.revision += 1
  pushEvent(ledger, {
    at: now,
    type: 'new-sign',
    source: `新版工作台·${ledger.final.actor}`,
    detail: `经办复核后签认唯一最终确认：结构化数量 ${ledger.structuredValue} 条，凭证 ${ledger.credential.credentialNo}`,
  })
  addTodo(ledger, 'migration', `批次 ${ledger.batchCode} 已由 ${ledger.final.actor} 最终签认 ${ledger.structuredValue} 条`, now)
  return { ledger, result: { ok: true, code: 'OK', message: `已复核签认：${ledger.batchCode} 最终确认 ${ledger.structuredValue} 条（唯一最终确认）` } }
}

/** 待核批由经办补齐结构化数量；旧原文字段保持不动，仍可查「待核」依据。 */
export function supplementCount(
  input: BatchLedger,
  value: number,
  actor: string,
  at?: string,
): { ledger: BatchLedger; result: OpResult } {
  const now = at ?? new Date().toISOString()
  if (!Number.isInteger(value) || value <= 0) {
    return { ledger: input, result: { ok: false, code: 'INVALID_COUNT', message: '补齐数量须为正整数' } }
  }
  const ledger: BatchLedger = JSON.parse(JSON.stringify(input)) as BatchLedger
  if (ledger.phase === 'none') {
    // 未迁移也允许先补录：直接建立草稿与凭证。
    const migrated = migrateBatch(ledger, now)
    if (!migrated.changed) {
      // 理论上 phase==='none' 一定 changed；保险处理。
    }
    Object.assign(ledger, migrated.ledger)
  }
  ledger.structuredValue = value
  ledger.structuredSource = 'operator-supplement'
  ledger.countState = '已补录'
  if (ledger.credential) {
    ledger.credential = { ...ledger.credential, countValue: value, status: '已补录可核对', conclusion: `凭证保留原${ledger.rawCount}，经办补齐后交接按 ${value} 核对` }
  }
  ledger.revision += 1
  pushEvent(ledger, {
    at: now,
    type: 'supplement-count',
    source: `新版工作台·${actor || '经办'}`,
    detail: `待核批补齐数量 ${value}（旧原文「${ledger.rawCount}」原样保留，作为首次退回依据）`,
  })
  addTodo(ledger, 'migration', `批次 ${ledger.batchCode} 已补齐数量 ${value}，可在流转链条凭凭证核对实收`, now)
  return { ledger, result: { ok: true, code: 'OK', message: `已补齐数量 ${value}；旧原文「${ledger.rawCount}」仍保留` } }
}

/** 流转链条把待核批退回：记录首次退回所使用的旧原文依据（追加、不可改）。 */
export function returnToPending(
  input: BatchLedger,
  opts: { actor?: string; reason?: string; at?: string },
): { ledger: BatchLedger; result: OpResult; record?: ReturnRecord } {
  const now = opts.at ?? new Date().toISOString()
  const ledger: BatchLedger = JSON.parse(JSON.stringify(input)) as BatchLedger
  const activeReturn = ledger.returns[ledger.returns.length - 1]
  if (ledger.reconciliation.status === 'returned' && ledger.structuredSource !== 'operator-supplement') {
    return {
      ledger: input,
      result: { ok: false, code: 'ALREADY_RETURNED', message: `该批已退回待核；首次退回依据已保留（旧原文「${activeReturn?.basisRaw ?? ledger.rawCount}」），补齐数量后再核对` },
      record: activeReturn,
    }
  }
  const basisText = `首次退回依据：旧原文「${ledger.rawCount}」${
    ledger.parseKind === 'pending' ? `（${ledger.parseReason}）` : '无法对应到有效数量'
  }，不能据此结为 0 条或已核对`
  const record: ReturnRecord = {
    seq: ledger.returns.length + 1,
    at: now,
    actor: opts.actor || '流转链条',
    action: '退回待核',
    reason: opts.reason?.trim() || '同步计数凭证数量待核，流转链条无法核对实收，退回原批次补齐数量',
    basisRaw: ledger.rawCount,
    basisText,
  }
  ledger.returns.push(record)
  ledger.reconciliation = {
    status: 'returned',
    actualReceived: null,
    expectedValue: ledger.structuredValue,
    chainRef: ledger.reconciliation.chainRef,
    checkedAt: null,
    message: `已退回待核：${basisText}`,
  }
  ledger.revision += 1
  pushEvent(ledger, { at: now, type: 'chain-return', source: `流转链条·${record.actor}`, detail: `${record.reason}；${basisText}` })
  addTodo(ledger, 'chain', `流转链条退回待核批 ${ledger.batchCode}：请补齐数量后再办。${basisText}`, now)
  return { ledger, result: { ok: true, code: 'OK', message: `已退回待核批 ${ledger.batchCode}，首次退回依据（旧原文「${ledger.rawCount}」）已留存` }, record }
}

/** 流转链条凭凭证核对实收；结果同步到原批次待办。 */
export function reconcileChain(
  input: BatchLedger,
  actualReceived: number | null,
  chainRef: string | null,
  at?: string,
): { ledger: BatchLedger; result: OpResult } {
  const now = at ?? new Date().toISOString()
  const ledger: BatchLedger = JSON.parse(JSON.stringify(input)) as BatchLedger
  if (!ledger.credential) {
    return { ledger: input, result: { ok: false, code: 'BATCH_NOT_FOUND', message: '该批尚未签发同步计数交接凭证，请先迁移' } }
  }
  if (ledger.structuredValue === null) {
    return {
      ledger: input,
      result: { ok: false, code: 'COUNT_PENDING', message: `凭证旧原文「${ledger.rawCount}」数量待核，流转链条不能据此结为 0 条；请先退回并在原批次补齐数量` },
    }
  }
  const expected = ledger.structuredValue
  const actual = actualReceived === null || Number.isNaN(actualReceived) ? expected : actualReceived
  if (!Number.isInteger(actual) || actual < 0) {
    return { ledger: input, result: { ok: false, code: 'INVALID_COUNT', message: '实收数量须为非负整数' } }
  }
  const matched = actual === expected
  ledger.reconciliation = {
    status: matched ? 'matched' : 'mismatch',
    actualReceived: actual,
    expectedValue: expected,
    chainRef,
    checkedAt: now,
    message: matched
      ? `凭凭证 ${ledger.credential.credentialNo} 核对实收 ${actual}，与结构化数量 ${expected} 一致（凭证原条数「${ledger.rawCount}」）`
      : `实收 ${actual} 与凭证数量 ${expected} 不一致（凭证原条数「${ledger.rawCount}」），退回复核`,
  }
  ledger.revision += 1
  pushEvent(ledger, {
    at: now,
    type: 'chain-reconcile',
    source: '流转链条·凭证核对',
    detail: ledger.reconciliation.message,
  })
  addTodo(
    ledger,
    'chain',
    `流转链条凭同步计数交接凭证 ${ledger.credential.credentialNo} 核对实收 ${actual}（原批 ${ledger.batchCode}，旧原文「${ledger.rawCount}」→ 结构化 ${expected}）：${matched ? '核对一致，结果已同步原批次待办' : '数量不符，待复核'}`,
    now,
  )
  return {
    ledger,
    result: matched
      ? { ok: true, code: 'OK', message: `核对实收 ${actual} 与凭证 ${expected} 一致，结果已同步到原批次待办` }
      : { ok: false, code: 'LEGACY_MISMATCH', message: `实收 ${actual} 与凭证数量 ${expected} 不一致` },
  }
}

/** 回执上给人看的结论语：明确旧确认的承接去向，禁止谎称另一批已核。 */
export function receiptVerdict(ledger: BatchLedger): { tone: 'success' | 'warn' | 'muted'; text: string } {
  if (ledger.final) {
    return { tone: 'success', text: `本批已由新版经办复核签认：${ledger.final.countValue} 条（唯一最终确认，${ledger.final.actor}）` }
  }
  if (ledger.legacy.status === 'inherited-draft') {
    return {
      tone: 'success',
      text: `旧确认（${ledger.legacy.labelCode}）已作为 ${ledger.legacy.countValue} 条承接进结构化计数草稿；请经办复核后签认一次`,
    }
  }
  if (ledger.legacy.status === 'reconfirm-required') {
    return { tone: 'warn', text: `旧确认（${ledger.legacy.labelCode}）仍留为待新版再确认：${ledger.legacy.reason}` }
  }
  if (ledger.legacy.status === 'received') {
    return { tone: 'warn', text: '旧版标签确认已先到，等待第一次迁移落地后承接' }
  }
  if (ledger.countState === '待核') {
    return { tone: 'warn', text: `旧原文「${ledger.rawCount}」无法解释，保留原字段与待核状态，须补齐数量后再办；不得计成 0 或已核对` }
  }
  if (ledger.phase === 'draft') {
    return { tone: 'muted', text: `结构化草稿已生成：旧原文 ${ledger.rawCount} → ${ledger.structuredValue} 条；暂无迟到旧确认，待经办复核签认` }
  }
  return { tone: 'muted', text: `旧记录：同步条数原文「${ledger.rawCount}」，尚未执行结构化迁移` }
}
