/**
 * 同步数量迁移服务：把纯领域逻辑接到本地数据层。
 *
 * - 台账（事件/凭证/退回/待办/最终确认）持久化在独立 localStorage 键，
 *   浏览器与 Node 验证脚本都通过 KvStorage / RowStore 适配器接入；
 * - 每个批次一把串行锁 + ledger.revision CAS，旧确认与第一次迁移即使
 *   被并发触发，提交也会被串行化，不会丢更新、不会出现两个最终确认；
 * - 结构化摘要镜像回 sync / chain / label 行（沿用 field-sampler:entries
 *   单一数据层与通用工作台表格），旧原文字段「同步条数」永不被覆盖。
 */
import type { EntryRow } from '../data/types'
import {
  createBatchFromRow,
  ingestLegacyConfirmation as ingestCore,
  migrateBatch as migrateCore,
  reconcileChain as reconcileCore,
  receiptVerdict,
  returnToPending as returnCore,
  signNewVersion as signCore,
  supplementCount as supplementCore,
  type BatchLedger,
  type LegacyConfirmInput,
  type LedgerData,
  type OpResult,
} from '../domain/sync-migration'

export const LEDGER_STORAGE_KEY = 'field-sampler:sync-ledger:v1'

export interface KvStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export interface RowStore {
  list(key: string): EntryRow[]
  save(key: string, rows: EntryRow[]): void
}

export class MemoryKv implements KvStorage {
  private map = new Map<string, string>()
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value)
  }
}

export class MemoryRowStore implements RowStore {
  constructor(private readonly rows: Record<string, EntryRow[]>) {}
  list(key: string): EntryRow[] {
    return this.rows[key] ?? []
  }
  save(key: string, rows: EntryRow[]): void {
    this.rows[key] = rows
  }
  snapshot(): Record<string, EntryRow[]> {
    return this.rows
  }
}

/** 串行化同一服务内的台账提交；任务抛错不会打断后续链。 */
class AsyncMutex {
  private chain: Promise<unknown> = Promise.resolve()
  run<T>(task: () => Promise<T> | T): Promise<T> {
    const current = this.chain.then(() => task())
    this.chain = current.then(
      () => undefined,
      () => undefined,
    )
    return current
  }
}

export interface ReceiptVM {
  batchKey: string
  batchCode: string
  syncedAt: string
  owner: string
  note: string
  rawCount: string
  parseKind: 'numeric' | 'pending'
  parseReason: string
  structuredValue: number | null
  structuredSource: BatchLedger['structuredSource']
  countState: string
  phase: BatchLedger['phase']
  phaseLabel: string
  migratedAt: string | null
  credentialNo: string | null
  credentialValue: number | null
  credentialConclusion: string | null
  credentialStatus: string | null
  legacy: BatchLedger['legacy']
  final: BatchLedger['final']
  reconciliation: BatchLedger['reconciliation']
  returns: BatchLedger['returns']
  todos: BatchLedger['todos']
  events: BatchLedger['events']
  revision: number
  verdict: { tone: 'success' | 'warn' | 'muted'; text: string }
  linkedLabel: { id: string; code: string; status: string; rawCount: string } | null
  chainRef: { id: string; code: string; status: string } | null
  canMigrate: boolean
  canSign: boolean
  canSupplement: boolean
  canReconcile: boolean
  canReturn: boolean
}

export interface MigrateAllResult {
  total: number
  migrated: number
  skipped: number
  failed: { batchKey: string; message: string }[]
  receipts: ReceiptVM[]
}

function rowText(row: EntryRow, field: string): string {
  const value = row[field]
  return value === undefined || value === null ? '' : String(value)
}

/**
 * 批次的规范身份是旧版就有的「同步批次」编号（旧环境写入也一定带它）；
 * 种子里的「批次键」仅作为内部别名，允许链条/标签用它回连。
 * 这样旧页迟到确认或旧环境重写都不可能把台账拆成另一个批。
 */
function batchIdentity(row: EntryRow): string {
  return rowText(row, '同步批次').trim()
}

function aliasKeys(row: EntryRow): string[] {
  return [rowText(row, '批次键').trim(), rowText(row, '同步批次').trim()].filter(Boolean)
}

function isPositiveInt(value: number): boolean {
  return Number.isInteger(value) && value > 0
}

export class MigrationService {
  private readonly mutex = new AsyncMutex()

  constructor(
    private readonly kv: KvStorage,
    private readonly rows: RowStore,
  ) {}

  // ---------- 台账持久化 ----------

  private loadLedger(): LedgerData {
    const raw = this.kv.getItem(LEDGER_STORAGE_KEY)
    if (!raw) return { version: 1, batches: {} }
    try {
      const parsed = JSON.parse(raw) as LedgerData
      if (!parsed || parsed.version !== 1 || typeof parsed.batches !== 'object') {
        return { version: 1, batches: {} }
      }
      return parsed
    } catch {
      return { version: 1, batches: {} }
    }
  }

  private saveLedger(data: LedgerData): void {
    this.kv.setItem(LEDGER_STORAGE_KEY, JSON.stringify(data))
  }

  resetLedger(): void {
    this.kv.setItem(LEDGER_STORAGE_KEY, JSON.stringify({ version: 1, batches: {} } satisfies LedgerData))
  }

  /** 清空台账并把镜像字段从 sync/chain/label 行上抹掉（配合重置示例数据）。 */
  reset(): void {
    this.resetLedger()
    const syncRows = this.rows.list('sync').map((row) => ({
      ...row,
      结构化数量: '',
      数量状态: rowText(row, '同步条数') === '待核' ? '待核' : '旧版原文',
      交接凭证号: '',
    }))
    this.rows.save('sync', syncRows)
    const chainRows = this.rows.list('chain').map((row) => ({ ...row, 交接凭证号: '', 实收核对结果: '' }))
    this.rows.save('chain', chainRows)
    const labelRows = this.rows.list('label').map((row) => ({ ...row, 确认承接: '' }))
    this.rows.save('label', labelRows)
  }

  // ---------- 行定位与镜像 ----------

  /** 按规范编号或内部别名定位 sync 原批行。 */
  private findSyncRow(identifier: string): EntryRow | undefined {
    const id = identifier.trim()
    return this.rows
      .list('sync')
      .find((row) => batchIdentity(row) === id || aliasKeys(row).includes(id))
  }

  /** 把任意链接标识解析为规范批次编号（同步批次），找不到返回 null。 */
  private resolveCanonicalKey(identifier: string): string | null {
    const row = this.findSyncRow(identifier)
    return row ? batchIdentity(row) : null
  }

  private findLinkedLabel(ledger: BatchLedger): EntryRow | undefined {
    return this.rows.list('label').find((row) => {
      const linkedKey = rowText(row, '关联同步批次键').trim()
      const linkedCode = rowText(row, '关联同步批次').trim()
      return linkedKey === ledger.batchKey || linkedCode === ledger.batchCode || linkedCode === ledger.batchKey
    })
  }

  private findChainRef(ledger: BatchLedger): EntryRow | undefined {
    return this.rows.list('chain').find((row) => {
      const linkedKey = rowText(row, '关联批次键').trim()
      const linkedCode = rowText(row, '关联同步批次').trim()
      return linkedKey === ledger.batchKey || linkedCode === ledger.batchCode || linkedCode === ledger.batchKey
    })
  }

  /** 把台账摘要镜像回通用数据行，工作台主表与导出仍能看到结构化结果。 */
  private mirrorToRows(ledger: BatchLedger): void {
    const syncRows = this.rows.list('sync')
    const syncIndex = syncRows.findIndex(
      (row) => batchIdentity(row) === ledger.batchCode || aliasKeys(row).includes(ledger.batchKey),
    )
    if (syncIndex >= 0) {
      const row = syncRows[syncIndex]
      const updated: EntryRow = {
        ...row,
        结构化数量: ledger.structuredValue === null ? PENDING_MIRROR : ledger.structuredValue,
        数量状态: ledger.countState,
        交接凭证号: ledger.credential?.credentialNo ?? '',
      }
      if (ledger.phase === 'signed' && ledger.final) {
        updated.status = '已确认'
        updated.pending = false
      }
      syncRows[syncIndex] = updated
      this.rows.save('sync', [...syncRows])
    }

    const chainRef = this.findChainRef(ledger)
    if (chainRef) {
      const chainRows = this.rows.list('chain')
      const idx = chainRows.findIndex((row) => Number(row.id) === Number(chainRef.id))
      if (idx >= 0) {
        chainRows[idx] = {
          ...chainRows[idx],
          交接凭证号: ledger.credential?.credentialNo ?? rowText(chainRows[idx], '交接凭证号'),
          实收核对结果: ledger.reconciliation.message || chainRows[idx]['实收核对结果'],
        }
        this.rows.save('chain', [...chainRows])
      }
    }

    if (ledger.legacy.status !== 'none') {
      const label = this.findLinkedLabel(ledger)
      if (label) {
        const labelRows = this.rows.list('label')
        const idx = labelRows.findIndex((row) => Number(row.id) === Number(label.id))
        if (idx >= 0) {
          const 承接 =
            ledger.legacy.status === 'inherited-draft'
              ? `已作为 ${ledger.legacy.countValue} 条承接`
              : ledger.legacy.status === 'reconfirm-required'
                ? '待新版再确认'
                : '旧确认已登记·待迁移承接'
          labelRows[idx] = { ...labelRows[idx], 确认承接: 承接 }
          this.rows.save('label', [...labelRows])
        }
      }
    }
  }

  /**
   * 串行化读-改-写：加载台账 → 取/建批次（规范身份）→ 纯领域变迁 → 落盘 → 镜像行。
   * 并发调用由互斥锁串行化；台账 revision 由纯逻辑递增，杜绝丢失更新与双最终确认。
   */
  private commit(
    identifier: string,
    mutate: (ledger: BatchLedger) => { ledger: BatchLedger; result: OpResult },
  ): Promise<OpResult & { ledger?: BatchLedger }> {
    return this.mutex.run(async () => {
      const data = this.loadLedger()
      const row = this.findSyncRow(identifier)
      if (!row) {
        return { ok: false, code: 'BATCH_NOT_FOUND' as const, message: `找不到标识为 ${identifier} 的回网同步原批，拒绝写入其它批次`, ledger: undefined }
      }
      const canonicalKey = batchIdentity(row)
      const current = data.batches[canonicalKey] ?? createBatchFromRow(row, new Date().toISOString(), canonicalKey)
      const outcome = mutate(current)
      // 纯逻辑保持 batchKey=规范编号；任何旧确认入参都不能改写身份。
      outcome.ledger.batchKey = canonicalKey
      outcome.ledger.batchCode = canonicalKey
      data.batches[canonicalKey] = outcome.ledger
      this.saveLedger(data)
      this.mirrorToRows(outcome.ledger)
      return { ...outcome.result, ledger: outcome.ledger }
    })
  }

  // ---------- 查询 ----------

  getReceipt(identifier: string): ReceiptVM | null {
    const row = this.findSyncRow(identifier)
    if (!row) return null
    const key = batchIdentity(row)
    const data = this.loadLedger()
    const ledger = data.batches[key] ?? createBatchFromRow(row, new Date().toISOString(), key)
    return this.toVM(ledger, row)
  }

  listReceipts(): ReceiptVM[] {
    return this.rows.list('sync').map((row) => {
      const key = batchIdentity(row)
      const data = this.loadLedger()
      const ledger = data.batches[key] ?? createBatchFromRow(row, new Date().toISOString(), key)
      return this.toVM(ledger, row)
    })
  }

  private toVM(ledger: BatchLedger, row: EntryRow): ReceiptVM {
    const label = this.findLinkedLabel(ledger)
    const chain = this.findChainRef(ledger)
    const verdict = receiptVerdict(ledger)
    return {
      batchKey: ledger.batchKey,
      batchCode: ledger.batchCode,
      syncedAt: rowText(row, '同步时间'),
      owner: rowText(row, '负责人'),
      note: rowText(row, '附注'),
      rawCount: ledger.rawCount,
      parseKind: ledger.parseKind,
      parseReason: ledger.parseReason,
      structuredValue: ledger.structuredValue,
      structuredSource: ledger.structuredSource,
      countState: ledger.countState,
      phase: ledger.phase,
      phaseLabel: ledger.phase === 'none' ? '未迁移' : ledger.phase === 'draft' ? '结构化草稿' : '新版已签认',
      migratedAt: ledger.migratedAt,
      credentialNo: ledger.credential?.credentialNo ?? null,
      credentialValue: ledger.credential?.countValue ?? null,
      credentialConclusion: ledger.credential?.conclusion ?? null,
      credentialStatus: ledger.credential?.status ?? null,
      legacy: ledger.legacy,
      final: ledger.final,
      reconciliation: ledger.reconciliation,
      returns: ledger.returns,
      todos: ledger.todos,
      events: ledger.events,
      revision: ledger.revision,
      verdict,
      linkedLabel: label
        ? { id: String(label.id), code: rowText(label, '标签编号'), status: rowText(label, 'status'), rawCount: rowText(label, '打印数量') }
        : null,
      chainRef: chain ? { id: String(chain.id), code: rowText(chain, '流转编号'), status: rowText(chain, 'status') } : null,
      canMigrate: ledger.phase === 'none',
      canSign: ledger.phase === 'draft' && ledger.final === null && ledger.structuredValue !== null,
      canSupplement: ledger.structuredValue === null,
      canReconcile: ledger.credential !== null && ledger.structuredValue !== null,
      canReturn: !(ledger.reconciliation.status === 'returned' && ledger.structuredSource !== 'operator-supplement'),
    }
  }

  // ---------- 动作 ----------

  async migrateBatch(batchKey: string): Promise<OpResult & { receipt?: ReceiptVM }> {
    const committed = await this.commit(batchKey, (ledger) => migrateCore(ledger, new Date().toISOString()))
    if (!committed.ok && committed.code === 'BATCH_NOT_FOUND') return committed
    const receipt = this.getReceipt(batchKey) ?? undefined
    return { ok: committed.ok, code: committed.code, message: committed.message, receipt }
  }

  async migrateAll(): Promise<MigrateAllResult> {
    const keys = this.rows.list('sync').map(batchIdentity)
    const receipts: ReceiptVM[] = []
    let migrated = 0
    let skipped = 0
    const failed: { batchKey: string; message: string }[] = []
    for (const key of keys) {
      const result = await this.migrateBatch(key)
      if (result.code === 'ALREADY_MIGRATED') skipped += 1
      else if (result.ok) migrated += 1
      else failed.push({ batchKey: key, message: result.message })
      const receipt = this.getReceipt(key)
      if (receipt) receipts.push(receipt)
    }
    return { total: keys.length, migrated, skipped, failed, receipts }
  }

  async ingestLegacyLabelConfirmation(claim: LegacyConfirmInput): Promise<OpResult & { receipt?: ReceiptVM }> {
    const committed = await this.commit(claim.batchKey, (ledger) => ingestCore(ledger, claim))
    if (committed.code === 'BATCH_NOT_FOUND') return committed
    const receipt = this.getReceipt(claim.batchKey) ?? undefined
    return { ok: committed.ok, code: committed.code, message: committed.message, receipt }
  }

  /** 供通用工作台「标签确认」动作提交后调用：把旧页确认接入同一仲裁。 */
  async onLabelActionCommitted(labelRow: EntryRow, action: string): Promise<OpResult | null> {
    if (action !== '标签确认') return null
    const linkedKey = rowText(labelRow, '关联同步批次键').trim()
    const linkedCode = rowText(labelRow, '关联同步批次').trim()
    // 链接可能给内部别名或规范编号；统一解析到规范批次身份，防止拆成另一个批。
    const targetKey = this.resolveCanonicalKey(linkedKey || linkedCode)
    if (!targetKey) {
      return {
        ok: false,
        code: 'BATCH_NOT_FOUND',
        message: `标签 ${rowText(labelRow, '标签编号')} 关联的原批 ${linkedKey || linkedCode || '（未登记）'} 不存在，旧确认未写入任何批次`,
      }
    }
    const rawCount = rowText(labelRow, '打印数量') || rowText(labelRow, '标签编号')
    return this.ingestLegacyLabelConfirmation({
      batchKey: targetKey,
      labelId: String(labelRow.id),
      labelCode: rowText(labelRow, '标签编号') || `LABEL-${labelRow.id}`,
      rawCount,
      actor: rowText(labelRow, '负责人'),
    })
  }

  async signNewVersion(batchKey: string, actor = '新版经办'): Promise<OpResult & { receipt?: ReceiptVM }> {
    const committed = await this.commit(batchKey, (ledger) => signCore(ledger, actor, new Date().toISOString()))
    if (committed.code === 'BATCH_NOT_FOUND') return committed
    const receipt = this.getReceipt(batchKey) ?? undefined
    return { ok: committed.ok, code: committed.code, message: committed.message, receipt }
  }

  async supplementCount(batchKey: string, value: number, actor = '经办'): Promise<OpResult & { receipt?: ReceiptVM }> {
    if (!isPositiveInt(value)) {
      return { ok: false, code: 'INVALID_COUNT', message: '补齐数量须为正整数（不得用 0 顶替待核）' }
    }
    const committed = await this.commit(batchKey, (ledger) => supplementCore(ledger, value, actor, new Date().toISOString()))
    if (committed.code === 'BATCH_NOT_FOUND') return committed
    const receipt = this.getReceipt(batchKey) ?? undefined
    return { ok: committed.ok, code: committed.code, message: committed.message, receipt }
  }

  async returnToPending(
    batchKey: string,
    opts: { actor?: string; reason?: string } = {},
  ): Promise<OpResult & { receipt?: ReceiptVM }> {
    const committed = await this.commit(batchKey, (ledger) =>
      returnCore(ledger, { actor: opts.actor, reason: opts.reason, at: new Date().toISOString() }),
    )
    if (committed.code === 'BATCH_NOT_FOUND') return committed
    const receipt = this.getReceipt(batchKey) ?? undefined
    return { ok: committed.ok, code: committed.code, message: committed.message, receipt }
  }

  async reconcileChain(
    batchKey: string,
    actualReceived: number | null,
    chainRef?: string | null,
  ): Promise<OpResult & { receipt?: ReceiptVM }> {
    const ref = chainRef ?? this.getReceipt(batchKey)?.chainRef?.code ?? null
    const committed = await this.commit(batchKey, (ledger) =>
      reconcileCore(ledger, actualReceived, ref ? String(ref) : null, new Date().toISOString()),
    )
    if (committed.code === 'BATCH_NOT_FOUND') return committed
    const receipt = this.getReceipt(batchKey) ?? undefined
    return { ok: committed.ok, code: committed.code, message: committed.message, receipt }
  }
}

const PENDING_MIRROR = '待核'
