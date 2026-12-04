/**
 * S11 上线前示例数据验证：旧版文本条数 → 保留原文的结构化数量迁移。
 *
 * 由 scripts/run-verify.mjs 用 esbuild 打包后在 Node 中运行：
 *   npm run verify:migration
 *
 * 覆盖验收口径：
 *  1. 007 旧记录：旧原文 "007" 与实际数值 7 都可查，凭证显示原007、交接按 7 核对；
 *  2. 待核旧记录：保留原字段与待核状态，任何路径都不得计成 0 或已核对；
 *  3. 旧确认与第一次迁移并发：串行化后只有一份结构化表示、一条凭证、一次承接，
 *     两个最终签认竞争只有一个成功（唯一最终确认）；
 *  4. 007 回执能如实显示「已作为 7 条承接」或「待新版再确认」，
 *     旧页迟到确认按原批身份落账，不会覆盖结构化表示或写到另一个批；
 *  5. 流转链条退回待核批 → 保留首次退回使用旧原文「待核」的依据 →
 *     补齐数量 → 凭凭证核对实收 → 结果同步原批次待办；
 *  6. 新旧环境读写：内存 KV 持久化后重建服务可读回；真实 local-service
 *     的「标签确认」动作钩子全链路可打通。
 */
import { SEED_ROWS } from '../frontend/src/data/seed'
import {
  MemoryKv,
  MemoryRowStore,
  MigrationService,
} from '../frontend/src/api/migration-service'
import { migrationBrowser } from '../frontend/src/api/migration-browser'
import * as localService from '../frontend/src/api/local-service'
import { parseLegacyCount } from '../frontend/src/domain/sync-migration'
import type { EntryRow } from '../frontend/src/data/types'

const K007 = 'SYNC-2026-007'
const KPEND = 'SYNC-2026-CHECK'
const K012 = 'SYNC-2026-012'

let checks = 0
let failures = 0
const failuresList: string[] = []

function assert(condition: boolean, message: string): void {
  checks += 1
  if (condition) {
    console.log(`  ✓ ${message}`)
  } else {
    failures += 1
    failuresList.push(message)
    console.error(`  ✗ ${message}`)
  }
}

function eq<T>(actual: T, expected: T, message: string): void {
  assert(Object.is(actual, expected), `${message}（期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}）`)
}

function freshSeededEnv(): { rows: Record<string, EntryRow[]>; kv: MemoryKv; store: MemoryRowStore; svc: MigrationService } {
  const rows = JSON.parse(JSON.stringify(SEED_ROWS)) as Record<string, EntryRow[]>
  const kv = new MemoryKv()
  const store = new MemoryRowStore(rows)
  const svc = new MigrationService(kv, store)
  return { rows, kv, store, svc }
}

function findSyncRow(rows: Record<string, EntryRow[]>, code: string): EntryRow {
  const row = rows.sync.find((r) => String(r['同步批次']) === code)
  if (!row) throw new Error(`种子缺少同步批次 ${code}`)
  return row
}

async function main(): Promise<void> {
  console.log('\n[0] 示例数据就位检查（真实 seed）')
  {
    const r007 = findSyncRow(SEED_ROWS, K007)
    const rpend = findSyncRow(SEED_ROWS, KPEND)
    eq(String(r007['同步条数']), '007', '种子中 007 批的旧版文本条数原文为 "007"')
    eq(String(rpend['同步条数']), '待核', '种子中待核批的旧版文本条数原文为 "待核"')
    assert(
      SEED_ROWS.chain.some((r) => String(r['关联同步批次']) === K007),
      '流转链条存在凭凭证核对 007 批的交接单 CHAIN-H007',
    )
    assert(
      SEED_ROWS.chain.some((r) => String(r['关联同步批次']) === KPEND),
      '流转链条存在待核批交接单 CHAIN-CHECK',
    )
    assert(
      SEED_ROWS.label.some((r) => String(r['标签编号']) === 'LABE-007' && String(r['打印数量']) === '007'),
      '标签打印存在旧页提交的 LABE-007（打印数量原文 007）',
    )
  }

  console.log('\n[1] 纯数字解析：007 → 7，原文保留；待核不可数值化')
  {
    const a = parseLegacyCount('007')
    assert(a.kind === 'numeric' && a.value === 7, 'parseLegacyCount("007") 得到数值 7')
    if (a.kind === 'numeric') {
      eq(a.raw, '007', '解析结果保留旧原文 "007"（含前导零）')
      assert(a.leadingZero === true, '识别出前导零')
    }
    const b = parseLegacyCount('待核')
    assert(b.kind === 'pending' && b.trimmed === '待核', 'parseLegacyCount("待核") 判为 pending')
    const c = parseLegacyCount(' 007 ')
    assert(c.kind === 'numeric' && c.value === 7 && c.raw === ' 007 ', '带空白的纯数字仍解析为 7，原始字符串原样保留')
    assert(parseLegacyCount('7条').kind === 'pending', '"7条" 不是纯数字 → 待核')
    assert(parseLegacyCount('').kind === 'pending', '空原文 → 待核，而不是 0')
  }

  console.log('\n[2] 场景一：带 007 旧记录启动工作台 → 凭证显示原007、交接按 7 核对')
  {
    const env = freshSeededEnv()
    const legacyRead = String(findSyncRow(env.rows, K007)['同步条数'])
    eq(legacyRead, '007', '旧环境读法：同步条数字段仍是旧原文 007')

    const before = env.svc.getReceipt(K007)
    assert(before !== null && before.phase === 'none' && before.structuredValue === null, '迁移前回执为未迁移、结构化数量为空')

    const migrated = await env.svc.migrateBatch(K007)
    assert(migrated.ok, `第一次迁移成功：${migrated.message}`)
    const receipt = env.svc.getReceipt(K007)!
    eq(receipt.rawCount, '007', '回执旧原文仍为 007')
    eq(receipt.structuredValue, 7, '007 的结构化数量应为 7')
    eq(receipt.countState, '已解析', '数量状态为已解析')
    assert(!!receipt.credentialNo, '已签发同步计数交接凭证号')
    assert(
      receipt.credentialConclusion?.includes('原007') && receipt.credentialConclusion.includes('按 7 核对'),
      `凭证结论同时显示原007与按 7 核对：「${receipt.credentialConclusion}」`,
    )
    assert(receipt.credentialValue === 7, '凭证上的核对数量为 7')

    // 通用数据行镜像：主表字段与原文共存。
    const row = findSyncRow(env.rows, K007)
    eq(String(row['同步条数']), '007', '迁移不覆盖旧原字段「同步条数」')
    eq(Number(row['结构化数量']), 7, '镜像字段「结构化数量」= 7')
    eq(String(row['交接凭证号']), receipt.credentialNo ?? '', '镜像字段「交接凭证号」与台账一致')
    eq(String(row['数量状态']), '已解析', '镜像字段「数量状态」= 已解析')
    const chainRow = env.rows.chain.find((r) => String(r['流转编号']) === 'CHAIN-H007')!
    eq(String(chainRow['交接凭证号']), receipt.credentialNo ?? '', '链条交接单镜像到同一凭证号')

    // 重开工作台：用同一持久化 KV 与行存储重建服务，状态可读回（新旧环境读写）。
    const reopened = new MigrationService(env.kv, env.store)
    const again = reopened.getReceipt(K007)!
    eq(again.structuredValue, 7, '重开后结构化数量仍为 7')
    eq(again.credentialNo, receipt.credentialNo, '重开后凭证号不变')
    eq(again.events.some((e) => e.type === 'migration-draft'), true, '重开后迁移审计事件仍在')

    // 幂等：再次迁移不重复生成。
    const second = await env.svc.migrateBatch(K007)
    eq(second.code, 'ALREADY_MIGRATED', '重复第一次迁移被幂等跳过')
    eq(env.svc.getReceipt(K007)!.events.filter((e) => e.type === 'migration-draft').length, 1, '迁移事件只有一条')
  }

  console.log('\n[3] 场景二：待核旧记录 → 链条不能据此结为 0 条')
  {
    const env = freshSeededEnv()
    const migrated = await env.svc.migrateBatch(KPEND)
    assert(migrated.ok, `待核批迁移完成（保留待核）：${migrated.message}`)
    const r = env.svc.getReceipt(KPEND)!
    eq(r.rawCount, '待核', '待核批旧原文保留为「待核」')
    eq(r.structuredValue, null, '待核批结构化数量为 null（不是 0）')
    eq(r.countState, '待核', '数量状态保持「待核」')
    assert(r.credentialNo !== null && r.credentialStatus === '待核', '签发的是待核凭证')
    assert(
      r.credentialConclusion?.includes('待核') && r.credentialValue === null && r.credentialConclusion?.includes('不得按 0'),
      `待核凭证结论必须声明保留待核且不得按 0 核对：「${r.credentialConclusion}」`,
    )

    const zeroAttempt = await env.svc.reconcileChain(KPEND, 0, 'CHAIN-CHECK')
    assert(!zeroAttempt.ok && zeroAttempt.code === 'COUNT_PENDING', '链条试图用 0 核对待核批被拒绝')
    eq(env.svc.getReceipt(KPEND)!.reconciliation.status, 'none', '被拒绝后没有产生任何核对结果（未结批）')

    const signEarly = await env.svc.signNewVersion(KPEND, '周核')
    assert(!signEarly.ok && signEarly.code === 'COUNT_PENDING', '待核批未补齐前不能最终签认')

    const supplementZero = await env.svc.supplementCount(KPEND, 0, '周核')
    assert(!supplementZero.ok && supplementZero.code === 'INVALID_COUNT', '补齐数量填 0 被拒绝（不得用 0 顶替待核）')
  }

  console.log('\n[4] 场景三：旧确认 × 第一次迁移并发 → 只有一个最终确认')
  // 4a. 规范叙事顺序：先迁移并准备交接，迟到旧标签确认随后到达。
  {
    const env = freshSeededEnv()
    await env.svc.migrateBatch(K007)
    const late = await env.svc.ingestLegacyLabelConfirmation({
      batchKey: K007,
      labelId: '4',
      labelCode: 'LABE-007',
      rawCount: '007',
      actor: '旧版经办·吴旧',
    })
    assert(late.ok, `迟到旧确认接入成功：${late.message}`)
    const r = env.svc.getReceipt(K007)!
    eq(r.legacy.status, 'inherited-draft', '迁移先落地时，匹配的旧确认进入 inherited-draft（已作为 7 条承接）')
    if (r.legacy.status === 'inherited-draft') {
      eq(r.legacy.countValue, 7, '承接数量为 7 条')
      assert(r.verdict.text.includes('已作为 7 条承接'), `回执结论明示承接：${r.verdict.text}`)
    }
    const labelRow = env.rows.label.find((x) => String(x['标签编号']) === 'LABE-007')!
    assert(String(labelRow['确认承接']).includes('7 条承接'), '标签行镜像「确认承接=已作为 7 条承接」')
  }

  // 4b. 反向顺序：旧确认先到，第一次迁移后承接。
  {
    const env = freshSeededEnv()
    const early = await env.svc.ingestLegacyLabelConfirmation({
      batchKey: K007,
      labelId: '4',
      labelCode: 'LABE-007',
      rawCount: '007',
    })
    assert(early.ok && early.code === 'OK', '旧确认先于迁移到达时先登记 received')
    eq(env.svc.getReceipt(K007)!.legacy.status, 'received', '迁移前旧确认状态为 received')
    await env.svc.migrateBatch(K007)
    const r = env.svc.getReceipt(K007)!
    eq(r.legacy.status, 'inherited-draft', '迁移落地时把先到旧确认承接为 7 条草稿')
    eq(r.structuredValue, 7, '结构化表示仍为 7')
  }

  // 4c. 真并发：Promise.all 同时触发迁移与旧确认；再并发两次最终签认。
  {
    const env = freshSeededEnv()
    const race = await Promise.all([
      env.svc.migrateBatch(K007),
      env.svc.ingestLegacyLabelConfirmation({
        batchKey: K007,
        labelId: '4',
        labelCode: 'LABE-007',
        rawCount: '007',
        actor: '旧版标签页',
      }),
    ])
    assert(race.every((x) => x.ok), '并发的迁移与旧确认都返回成功（串行仲裁后无失败）')
    const ledgerRaw = env.kv.getItem('field-sampler:sync-ledger:v1') ?? '{}'
    const ledger = JSON.parse(ledgerRaw) as { batches: Record<string, unknown> }
    eq(Object.keys(ledger.batches).length, 1, '并发后台账中该批只有一份记录（没有拆出另一个批）')
    const r = env.svc.getReceipt(K007)!
    eq(r.structuredValue, 7, '并发后结构化数量唯一且为 7')
    eq(r.credentialNo, 'HZ-SYNC-2026-007', '只有一张交接凭证')
    eq(r.events.filter((e) => e.type === 'migration-draft').length, 1, '第一次迁移事件恰好一条')
    eq(r.events.filter((e) => e.type === 'legacy-confirm-received').length, 1, '旧确认到达事件恰好一条')
    assert(
      r.legacy.status === 'inherited-draft' || r.legacy.status === 'received',
      `并发仲裁后旧确认状态一致（实际 ${r.legacy.status}）`,
    )

    const signs = await Promise.all([
      env.svc.signNewVersion(K007, '经办A'),
      env.svc.signNewVersion(K007, '经办B'),
    ])
    const wins = signs.filter((s) => s.ok)
    const loses = signs.filter((s) => !s.ok && s.code === 'ALREADY_FINALIZED')
    eq(wins.length, 1, '两个并发最终签认只有一个成功')
    eq(loses.length, 1, '另一个签认收到 ALREADY_FINALIZED 冲突')
    const final = env.svc.getReceipt(K007)!.final
    assert(final !== null, '台账存在唯一最终确认')
    eq(final?.countValue, 7, '唯一最终确认数量为 7')
    const signedRow = findSyncRow(env.rows, K007)
    eq(String(signedRow.status), '已确认', '签认后原批次状态同步为已确认')
    assert(signedRow.pending === false, '签认后原批次不再挂待办')

    const third = await env.svc.signNewVersion(K007, '经办C')
    assert(!third.ok && third.code === 'ALREADY_FINALIZED', '第三次签认仍被拒绝：最终确认只有一个')
  }

  console.log('\n[5] 场景四：007 回执的两种去向 + 防跨批覆盖 + 重复幂等')
  {
    // 不一致旧确认 → 待新版再确认分支。
    const env = freshSeededEnv()
    await env.svc.migrateBatch(K007)
    const mismatch = await env.svc.ingestLegacyLabelConfirmation({
      batchKey: K007,
      labelId: '9',
      labelCode: 'LABE-009',
      rawCount: '009',
    })
    assert(!mismatch.ok && mismatch.code === 'LEGACY_MISMATCH', '数量不一致的旧确认不自动承接')
    const r = env.svc.getReceipt(K007)!
    eq(r.legacy.status, 'reconfirm-required', '回执状态为待新版再确认')
    assert(r.verdict.text.includes('待新版再确认'), `回执明示仍留待新版再确认：${r.verdict.text}`)
    assert(r.final === null, '待再确认期间没有最终确认，不能因旧页提交就声称已核')
    const sign = await env.svc.signNewVersion(K007, '周核')
    assert(sign.ok, '经办复核后可在新版签认唯一最终确认')

    // 未知原批：拒绝写入，绝不创建/覆盖另一个批。
    const ghost = await env.svc.ingestLegacyLabelConfirmation({
      batchKey: 'SYNC-NOT-EXIST',
      labelId: 'x',
      labelCode: 'LABE-X',
      rawCount: '007',
    })
    assert(!ghost.ok && ghost.code === 'BATCH_NOT_FOUND', '旧确认指向不存在的原批时被拒绝')
    const ledger = JSON.parse(env.kv.getItem('field-sampler:sync-ledger:v1') ?? '{}') as { batches: Record<string, unknown> }
    assert(!('SYNC-NOT-EXIST' in ledger.batches), '没有为未知批创建台账（不会变成另一个批）')
    eq(Object.keys(ledger.batches).length, 1, '台账仍只有 007 这一个批')
  }
  {
    // 同一条旧确认重复到达：幂等。
    const env = freshSeededEnv()
    await env.svc.migrateBatch(K007)
    const claim = { batchKey: K007, labelId: '4', labelCode: 'LABE-007', rawCount: '007' }
    await env.svc.ingestLegacyLabelConfirmation(claim)
    const dup = await env.svc.ingestLegacyLabelConfirmation(claim)
    eq(dup.code, 'DUPLICATE_LEGACY', '同一标签旧确认重复到达返回 DUPLICATE_LEGACY')
    const r = env.svc.getReceipt(K007)!
    eq(r.events.filter((e) => e.type === 'legacy-confirm-received').length, 1, '旧确认到达事件不重复')
    eq(r.legacy.status, 'inherited-draft', '承接状态保持不变')
  }

  console.log('\n[6] 场景五：链条退回待核批 → 旧原文依据留存 → 补齐 → 核对实收同步待办')
  {
    const env = freshSeededEnv()
    await env.svc.migrateBatch(KPEND)

    const ret = await env.svc.returnToPending(KPEND, { actor: '流转链条·赵核链', reason: '凭证数量待核，无法核对实收' })
    assert(ret.ok, '流转链条执行退回待核成功')
    let r = env.svc.getReceipt(KPEND)!
    eq(r.returns.length, 1, '产生一条退回记录')
    eq(r.returns[0].basisRaw, '待核', '首次退回依据使用旧原文「待核」')
    assert(r.returns[0].basisText.includes('旧原文「待核」'), `首次退回依据文本保留旧原文：${r.returns[0].basisText}`)
    assert(r.todos.some((t) => t.source === 'chain' && t.text.includes('退回待核批')), '退回结果同步到原批次待办')
    const chainCardBasis = r.returns[0].basisText
    assert(chainCardBasis.length > 0, '链条页面可展示首次退回依据')

    const dupReturn = await env.svc.returnToPending(KPEND, { actor: '流转链条·赵核链' })
    assert(!dupReturn.ok && dupReturn.code === 'ALREADY_RETURNED', '未补齐前重复退回被拦截，首次依据不被冲刷')
    eq(env.svc.getReceipt(KPEND)!.returns.length, 1, '退回记录仍只有首次一条')

    const supp = await env.svc.supplementCount(KPEND, 8, '经办·周核')
    assert(supp.ok, `经办补齐数量 8 成功：${supp.message}`)
    r = env.svc.getReceipt(KPEND)!
    eq(r.structuredValue, 8, '结构化数量更新为经办补齐值 8')
    eq(r.structuredSource, 'operator-supplement', '数量来源标记为经办补齐')
    eq(r.rawCount, '待核', '旧原文字段仍是「待核」（依据不丢）')
    eq(r.parseKind, 'pending', '旧原文解析结论仍为待核（没有被改写成数字）')
    eq(r.countState, '已补录', '数量状态变为已补录')

    const recon = await env.svc.reconcileChain(KPEND, 8, 'CHAIN-CHECK')
    assert(recon.ok, `凭凭证核对实收 8 一致：${recon.message}`)
    r = env.svc.getReceipt(KPEND)!
    eq(r.reconciliation.status, 'matched', '链条核对状态 matched')
    eq(r.reconciliation.actualReceived, 8, '实收录入 8')
    assert(
      r.todos.some((t) => t.source === 'chain' && t.text.includes('核对实收 8') && t.text.includes('已同步原批次待办')),
      '核对结果同步到原批次待办（含凭证号与旧原文→结构化对照）',
    )
    eq(r.returns[0].basisRaw, '待核', '补齐并核对后，首次退回的旧原文依据仍在最前且未改')

    const sign = await env.svc.signNewVersion(KPEND, '经办·周核')
    assert(sign.ok, '补齐核对后经办复核签认成功')
    eq(env.svc.getReceipt(KPEND)!.final?.countValue, 8, '待核批最终按补齐值 8 确认，而非 0')
  }

  console.log('\n[7] 新旧环境读写：旧形态行 + 旧页写入不会分叉台账')
  {
    // 构造一份「旧环境」存储：sync 行只有旧版字段（无批次键、无镜像字段），
    // label 行只用关联批次编号回连。
    const legacyRows: Record<string, EntryRow[]> = {
      sync: [
        {
          id: 1, status: '待确认', pending: true, abnormal: false,
          同步批次: K007, 同步时间: '2026-12-04 08:30', 同步条数: '007',
          冲突处理: '旧版', 负责人: '周核', 附注: '旧环境数据',
        } as EntryRow,
      ],
      label: [
        {
          id: 4, status: '待确认', pending: true, abnormal: false,
          标签编号: 'LABE-007', 标签格式: '旧版', 打印数量: '007', 打印日期: '2026-12-04',
          负责人: '吴旧', 附注: '旧页', 关联同步批次: K007,
        } as EntryRow,
      ],
      chain: [
        {
          id: 4, status: '待确认', pending: true, abnormal: false,
          流转编号: 'CHAIN-H007', 样品编号: 'SAMPLE-007', 交接人员: '林', 交接时间: '',
          负责人: '赵', 附注: '', 关联同步批次: K007,
        } as EntryRow,
      ],
    }
    const kv = new MemoryKv()
    const store = new MemoryRowStore(legacyRows)
    const svc = new MigrationService(kv, store)

    const mig = await svc.migrateBatch(K007)
    assert(mig.ok, '旧形态数据可直接迁移（规范身份=同步批次编号）')

    // 模拟旧版页面后来又保存了一次原批（旧字段形态覆盖 entries 行）。
    store.save('sync', [
      {
        id: 1, status: '已确认', pending: false, abnormal: false,
        同步批次: K007, 同步时间: '2026-12-04 08:30', 同步条数: '007',
        冲突处理: '旧版', 负责人: '周核', 附注: '旧页后来确认',
      } as EntryRow,
    ])

    // 真实钩子入口：local-service 的标签确认动作会调用同一个方法。
    const labelRow = store.list('label')[0]
    const hookResult = await svc.onLabelActionCommitted(labelRow, '标签确认')
    assert(hookResult !== null && hookResult.ok, `旧页标签确认钩子接入成功：${hookResult?.message}`)

    const ledger = JSON.parse(kv.getItem('field-sampler:sync-ledger:v1') ?? '{}') as { batches: Record<string, unknown> }
    eq(Object.keys(ledger.batches).length, 1, '旧页重写后台账仍只有原批一份，没有分叉成另一个批')
    const r = svc.getReceipt(K007)!
    eq(r.structuredValue, 7, '已保存的结构化表示（7）未被旧页写入覆盖')
    eq(r.rawCount, '007', '旧原文 007 仍可查')
    eq(r.legacy.status, 'inherited-draft', '迟到旧确认仍按原批承接为 7 条')
    const chain = svc.getReceipt(K007)!.chainRef
    assert(chain?.code === 'CHAIN-H007', '链条仍按批次编号回连到原交接单')

    // 新环境写：签认落盘，重建服务后仍在。
    await svc.signNewVersion(K007, '新版经办')
    const reopened = new MigrationService(kv, store)
    eq(reopened.getReceipt(K007)!.phase, 'signed', '新环境签认结果持久化，重开可读')
  }

  console.log('\n[8] 真实 local-service 动作钩子全链路（浏览器单例 + 内存 localStorage）')
  {
    const mem = new Map<string, string>()
    const memLocalStorage: Storage = {
      get length() { return mem.size },
      clear: () => mem.clear(),
      getItem: (k: string) => (mem.has(k) ? (mem.get(k) as string) : null),
      key: (i: number) => Array.from(mem.keys())[i] ?? null,
      removeItem: (k: string) => void mem.delete(k),
      setItem: (k: string, v: string) => void mem.set(k, String(v)),
    } as Storage
    Object.defineProperty(globalThis, 'window', { value: { localStorage: memLocalStorage }, configurable: true })

    // 全新浏览器环境：local-store 首次读取会把真实 seed 写入 localStorage。
    const syncBefore = localService.listEntries('sync').items
    assert(syncBefore.some((r) => String(r['同步条数']) === '007'), 'local-service 播种的 sync 含 007 记录')

    const migrateResult = await migrationBrowser.migrateBatch(K007)
    assert(migrateResult.ok, '浏览器单例执行第一次迁移成功')

    // 在标签打印页对 LABE-007（id=4）点「标签确认」——与 UI 按钮同一入口。
    const actionResult = await localService.runAction('label', 4, '标签确认')
    assert(actionResult.ok, `local-service 标签确认动作成功：${actionResult.message.slice(0, 60)}…`)
    assert(actionResult.message.includes('同步迁移回执'), '动作回执附带跨模块迁移仲裁说明')

    const receipt = migrationBrowser.getReceipt(K007)
    assert(receipt !== null && receipt.legacy.status === 'inherited-draft', '经真实动作钩子后，LABE-007 旧确认已承接为 7 条草稿')
    eq(receipt?.structuredValue, 7, '真实链路下 007 → 7')

    const labelAfter = localService.listEntries('label').items.find((r) => Number(r.id) === 4)!
    assert(String(labelAfter['status']) === '已确认', '标签行状态为已确认（旧页动作真实落盘）')
    assert(String(labelAfter['确认承接']).includes('7 条承接'), '标签行显示承接结果')

    // resetModule('sync') 同时清空迁移台账。
    localService.resetModule('sync')
    assert(migrationBrowser.getReceipt(K007)?.phase === 'none' || migrationBrowser.getReceipt(K007) === null, '重置 sync 模块后台账回到未迁移')
  }

  console.log(`\n========================================`)
  console.log(`验证项 ${checks} 条，失败 ${failures} 条`)
  if (failures > 0) {
    console.error('失败明细：\n - ' + failuresList.join('\n - '))
    process.exitCode = 1
  } else {
    console.log('全部通过：007→7、待核不结 0、并发唯一最终确认、回执两种去向、退回依据与补齐核对均符合口径。')
  }
}

main().catch((error) => {
  console.error('验证脚本异常：', error)
  process.exit(2)
})
