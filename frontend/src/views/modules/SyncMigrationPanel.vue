<template>
  <section class="migration-panel" data-testid="sync-migration-panel">
    <div class="panel-head">
      <div class="panel-title">
        <h3>旧版文本条数迁移 · 结构化数量回执</h3>
        <p class="panel-desc">
          回网同步把旧版文本条数迁移为<strong>保留原文的结构化数量</strong>：纯数字原文（如
          <code>007</code>）解析为实际数值 <strong>7</strong>；无法解释的旧值（如
          <code>待核</code>）保留原字段与待核状态，<strong>不得计成 0 或已核对</strong>。
          批次凭「同步计数交接凭证」在流转链条核对实收，迟到的旧标签确认按原批承接，最终确认全批唯一。
        </p>
      </div>
      <div class="page-actions">
        <button
          class="btn primary"
          type="button"
          data-testid="sync-migrate-all"
          :disabled="busyKey === 'all'"
          @click="migrateAll"
        >
          {{ busyKey === 'all' ? '迁移中…' : '一键执行第一次迁移' }}
        </button>
        <button class="btn ghost" type="button" data-testid="sync-reset-demo" @click="resetDemo">
          重置示例数据
        </button>
      </div>
    </div>

    <p v-if="notice" class="panel-notice" :class="notice.tone" data-testid="sync-panel-message">
      {{ notice.text }}
    </p>

    <p v-if="!receipts.length" class="empty-state">暂无回网同步旧记录，可先在上方登记表登记旧版批次。</p>

    <div class="receipt-grid">
      <article
        v-for="r in receipts"
        :key="r.batchKey"
        class="receipt-card"
        :class="{ 'is-pending': r.structuredValue === null, 'is-signed': r.phase === 'signed' }"
        :data-testid="`sync-receipt-card-${r.batchKey}`"
        :data-batch-key="r.batchKey"
        :data-phase="r.phase"
      >
        <header class="receipt-head">
          <div>
            <span class="batch-code">{{ r.batchCode }}</span>
            <span class="batch-key">{{ r.batchKey }}</span>
          </div>
          <div class="badges">
            <span class="badge" :data-testid="`count-state-${r.batchKey}`" :class="countBadgeClass(r)">
              数量状态：{{ r.countState }}
            </span>
            <span class="badge" :class="r.phase === 'signed' ? 'ok' : 'info'">迁移：{{ r.phaseLabel }}</span>
            <span v-if="r.final" class="badge ok" :data-testid="`final-confirm-${r.batchKey}`">
              唯一最终确认：{{ r.final.countValue }} 条
            </span>
          </div>
        </header>

        <dl class="receipt-fields">
          <dt>旧版原文（原字段保留可查）</dt>
          <dd>
            <code class="raw-count" :data-testid="`raw-count-${r.batchKey}`">{{ r.rawCount === '' ? '（空）' : r.rawCount }}</code>
            <span v-if="r.parseKind === 'numeric' && r.rawCount !== String(r.structuredValue ?? '')" class="parse-hint">
              纯数字 → 实际数值 {{ r.structuredValue }}
            </span>
          </dd>

          <dt>结构化数量</dt>
          <dd>
            <strong class="structured-count" :data-testid="`structured-count-${r.batchKey}`">
              {{ r.structuredValue === null ? '待核（无数值，禁止按 0）' : r.structuredValue }}
            </strong>
            <span v-if="r.structuredSource === 'operator-supplement'" class="parse-hint">（经办补齐）</span>
          </dd>

          <dt>同步计数交接凭证</dt>
          <dd>
            <span v-if="r.credentialNo" class="credential" :data-testid="`credential-${r.batchKey}`">
              <span class="cred-no">{{ r.credentialNo }}</span>
              <span class="cred-conclusion">{{ r.credentialConclusion }}</span>
            </span>
            <span v-else class="muted">第一次迁移后签发凭证</span>
          </dd>

          <dt>旧标签确认（迟到）</dt>
          <dd :data-testid="`legacy-state-${r.batchKey}`">{{ legacyText(r) }}</dd>

          <dt>流转链条核对</dt>
          <dd :data-testid="`recon-state-${r.batchKey}`">{{ reconText(r) }}</dd>
        </dl>

        <p class="verdict" :class="r.verdict.tone" :data-testid="`receipt-verdict-${r.batchKey}`">
          {{ r.verdict.text }}
        </p>

        <ul v-if="r.todos.length" class="todo-list" :data-testid="`receipt-todos-${r.batchKey}`">
          <li v-for="todo in r.todos" :key="todo.id" :class="{ done: todo.done }">
            <span class="todo-dot">{{ todo.done ? '✓' : '•' }}</span>{{ todo.text }}
          </li>
        </ul>

        <div v-if="r.returns.length" class="return-basis" :data-testid="`receipt-returns-${r.batchKey}`">
          <p v-for="ret in r.returns" :key="ret.seq" class="return-line">
            <strong>第 {{ ret.seq }} 次退回（{{ ret.actor }}）：</strong>{{ ret.basisText }}
          </p>
        </div>

        <div v-if="r.canSupplement" class="supplement-row">
          <label>
            <span>补齐数量（正整数）</span>
            <input
              v-model="supplementValues[r.batchKey]"
              type="number"
              min="1"
              step="1"
              :data-testid="`sync-supplement-input-${r.batchKey}`"
              placeholder="例如 8"
            />
          </label>
          <button
            class="btn"
            type="button"
            :data-testid="`sync-supplement-${r.batchKey}`"
            :disabled="busyKey === r.batchKey"
            @click="supplement(r)"
          >
            补齐数量
          </button>
        </div>

        <div class="card-actions">
          <button
            v-if="r.canMigrate"
            class="btn primary"
            type="button"
            :data-testid="`sync-migrate-${r.batchKey}`"
            :disabled="busyKey === r.batchKey"
            @click="migrateOne(r)"
          >
            执行第一次迁移
          </button>
          <button
            class="btn"
            type="button"
            :data-testid="`sync-open-receipt-${r.batchKey}`"
            @click="openReceipt(r.batchKey)"
          >
            打开回执
          </button>
          <button
            v-if="r.canSign"
            class="btn primary"
            type="button"
            :data-testid="`sync-sign-${r.batchKey}`"
            :disabled="busyKey === r.batchKey"
            @click="sign(r)"
          >
            复核并签认（唯一最终确认）
          </button>
          <button
            class="btn ghost"
            type="button"
            :data-testid="`sync-simulate-legacy-${r.batchKey}`"
            :disabled="busyKey === r.batchKey"
            @click="simulateLegacy(r)"
          >
            模拟旧标签页迟到确认{{ r.linkedLabel ? `（${r.linkedLabel.code}）` : '' }}
          </button>
        </div>
      </article>
    </div>

    <div v-if="active" class="modal-backdrop" data-testid="sync-receipt-modal" @click.self="closeReceipt">
      <div class="modal receipt-modal" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h3>007 回执 · {{ active.batchCode }}（{{ active.batchKey }}）</h3>
          <button class="link" type="button" data-testid="sync-receipt-modal-close" @click="closeReceipt">关闭 ✕</button>
        </div>

        <p class="verdict" :class="active.verdict.tone" data-testid="receipt-modal-verdict">
          {{ active.verdict.text }}
        </p>

        <table class="receipt-detail-table">
          <tbody>
            <tr><th>旧版原文</th><td><code data-testid="modal-raw-count">{{ active.rawCount }}</code>（原字段「同步条数」保留）</td></tr>
            <tr><th>实际数值</th><td data-testid="modal-structured-count">{{ active.structuredValue === null ? '待核（null，不是 0）' : active.structuredValue }}</td></tr>
            <tr><th>交接凭证</th><td>{{ active.credentialNo ?? '未签发' }} ｜ {{ active.credentialConclusion ?? '—' }}</td></tr>
            <tr><th>旧标签确认</th><td data-testid="modal-legacy-state">{{ legacyText(active) }}</td></tr>
            <tr><th>最终确认</th><td data-testid="modal-final">{{ active.final ? `${active.final.actor} 于 ${active.final.at} 签认 ${active.final.countValue} 条` : '尚无最终确认（只允许一个）' }}</td></tr>
            <tr><th>链条核对</th><td>{{ reconText(active) }}</td></tr>
          </tbody>
        </table>

        <div v-if="active.returns.length" class="modal-section">
          <h4>退回依据（首次退回使用旧原文，永久保留）</h4>
          <ul data-testid="modal-returns">
            <li v-for="ret in active.returns" :key="ret.seq">{{ ret.at }} 第 {{ ret.seq }} 次退回 · {{ ret.basisText }}</li>
          </ul>
        </div>

        <div class="modal-section">
          <h4>原批次待办（链条核对结果同步）</h4>
          <ul data-testid="modal-todos">
            <li v-for="todo in active.todos" :key="todo.id" :class="{ done: todo.done }">{{ todo.text }}</li>
            <li v-if="!active.todos.length" class="muted">暂无待办</li>
          </ul>
        </div>

        <div class="modal-section">
          <h4>流转记录（并发仲裁与审计）</h4>
          <ol class="event-timeline" data-testid="receipt-events">
            <li v-for="ev in active.events" :key="ev.seq">
              <span class="event-at">{{ ev.at }}</span>
              <span class="event-type">{{ eventTypeLabel(ev.type) }}</span>
              <span class="event-detail">{{ ev.detail }}</span>
            </li>
            <li v-if="!active.events.length" class="muted">尚无迁移记录</li>
          </ol>
        </div>

        <div class="page-actions modal-actions">
          <button class="btn" type="button" data-testid="sync-receipt-modal-close-2" @click="closeReceipt">关闭回执</button>
          <button
            v-if="active.canSign"
            class="btn primary"
            type="button"
            data-testid="modal-sign"
            @click="sign(active)"
          >
            复核并签认
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import { resetModule } from '@/api/local-service'
import { migrationBrowser } from '@/api/migration-browser'
import type { ReceiptVM } from '@/api/migration-service'
import type { OpResult } from '@/domain/sync-migration'

const emit = defineEmits<{ (event: 'changed'): void }>()

const receipts = ref<ReceiptVM[]>([])
const notice = ref<{ tone: 'ok' | 'err' | 'warn'; text: string } | null>(null)
const busyKey = ref('')
const activeKey = ref<string | null>(null)
const supplementValues = ref<Record<string, string>>({})

const active = computed<ReceiptVM | null>(() => receipts.value.find((item) => item.batchKey === activeKey.value) ?? null)

async function load() {
  receipts.value = migrationBrowser.listReceipts()
}

function legacyText(r: ReceiptVM): string {
  const legacy = r.legacy
  switch (legacy.status) {
    case 'none':
      return '暂无旧版标签确认'
    case 'received':
      return `旧确认 ${legacy.labelCode} 已先到达（原文「${legacy.rawCount}」），等待第一次迁移承接`
    case 'inherited-draft':
      return `旧确认 ${legacy.labelCode}（旧原文「${legacy.rawCount}」）已作为 ${legacy.countValue} 条承接进结构化计数草稿`
    case 'reconfirm-required':
      return `旧确认 ${legacy.labelCode}（旧原文「${legacy.rawCount}」）仍留为待新版再确认：${legacy.reason}`
  }
}

function reconText(r: ReceiptVM): string {
  const rec = r.reconciliation
  if (rec.status === 'none') return '尚未在流转链条核对实收'
  if (rec.status === 'returned') return `已退回待核：${rec.message}`
  if (rec.status === 'matched') return `核对一致：实收 ${rec.actualReceived}，凭证数量 ${rec.expectedValue}`
  return `核对不符：实收 ${rec.actualReceived}，凭证数量 ${rec.expectedValue}`
}

function countBadgeClass(r: ReceiptVM): string {
  if (r.countState === '已解析') return 'ok'
  if (r.countState === '已补录') return 'info'
  if (r.countState === '待核') return 'warn'
  return 'muted-badge'
}

function eventTypeLabel(type: string): string {
  const labels: Record<string, string> = {
    'migration-draft': '第一次迁移',
    'legacy-confirm-received': '旧确认到达',
    'legacy-inherited': '旧确认承接',
    'legacy-reconfirm': '待新版再确认',
    'supplement-count': '补齐数量',
    'chain-return': '链条退回',
    'chain-reconcile': '凭证核对实收',
    'new-sign': '新版最终签认',
    'duplicate-ignored': '重复幂等忽略',
  }
  return labels[type] ?? type
}

function showResult(result: OpResult) {
  const tone = result.ok ? (result.code === 'DUPLICATE_LEGACY' ? 'warn' : 'ok') : 'err'
  notice.value = { tone: result.ok ? tone : 'err', text: result.message || '操作完成' }
}

async function migrateAll() {
  busyKey.value = 'all'
  notice.value = null
  try {
    const summary = await migrationBrowser.migrateAll()
    await load()
    emit('changed')
    notice.value = {
      tone: summary.failed.length ? 'warn' : 'ok',
      text: `第一次迁移完成：共 ${summary.total} 批，新迁移 ${summary.migrated} 批，已迁移跳过 ${summary.skipped} 批${
        summary.failed.length ? `，失败 ${summary.failed.length} 批` : ''
      }。007 → 结构化数量 7；待核批保留「待核」。`,
    }
  } catch (error) {
    notice.value = { tone: 'err', text: error instanceof Error ? error.message : '迁移失败' }
  } finally {
    busyKey.value = ''
  }
}

async function migrateOne(r: ReceiptVM) {
  busyKey.value = r.batchKey
  notice.value = null
  try {
    const result = await migrationBrowser.migrateBatch(r.batchKey)
    showResult(result)
    await load()
    emit('changed')
  } catch (error) {
    notice.value = { tone: 'err', text: error instanceof Error ? error.message : '迁移失败' }
  } finally {
    busyKey.value = ''
  }
}

async function sign(r: ReceiptVM) {
  busyKey.value = r.batchKey
  notice.value = null
  try {
    const result = await migrationBrowser.signNewVersion(r.batchKey, r.owner || '新版经办')
    showResult(result)
    await load()
    emit('changed')
  } catch (error) {
    notice.value = { tone: 'err', text: error instanceof Error ? error.message : '签认失败' }
  } finally {
    busyKey.value = ''
  }
}

async function supplement(r: ReceiptVM) {
  // type="number" 的 v-model 在 Vue 中可能给出 number，统一转字符串再校验。
  const rawValue = String(supplementValues.value[r.batchKey] ?? '').trim()
  const value = Number(rawValue)
  if (!rawValue || !Number.isInteger(value) || value <= 0) {
    notice.value = { tone: 'err', text: '请输入正整数补齐数量（待核不得用 0 顶替）' }
    return
  }
  busyKey.value = r.batchKey
  notice.value = null
  try {
    const result = await migrationBrowser.supplementCount(r.batchKey, value, r.owner || '经办')
    showResult(result)
    if (result.ok) supplementValues.value[r.batchKey] = ''
    await load()
    emit('changed')
  } catch (error) {
    notice.value = { tone: 'err', text: error instanceof Error ? error.message : '补齐失败' }
  } finally {
    busyKey.value = ''
  }
}

async function simulateLegacy(r: ReceiptVM) {
  busyKey.value = r.batchKey
  notice.value = null
  try {
    const claim = r.linkedLabel
      ? {
          batchKey: r.batchKey,
          labelId: r.linkedLabel.id,
          labelCode: r.linkedLabel.code,
          rawCount: r.linkedLabel.rawCount || r.rawCount,
          actor: '旧版标签页',
        }
      : { batchKey: r.batchKey, labelId: `LEGACY-${r.batchKey}`, labelCode: `LABE-${r.batchKey}`, rawCount: r.rawCount, actor: '旧版标签页' }
    const result = await migrationBrowser.ingestLegacyLabelConfirmation(claim)
    showResult(result)
    await load()
    emit('changed')
  } catch (error) {
    notice.value = { tone: 'err', text: error instanceof Error ? error.message : '旧确认接入失败' }
  } finally {
    busyKey.value = ''
  }
}

function openReceipt(batchKey: string) {
  activeKey.value = batchKey
}

function closeReceipt() {
  activeKey.value = null
}

async function resetDemo() {
  notice.value = null
  try {
    // 三个关联模块一起回到 S11 示例播种，迁移台账同步清空。
    resetModule('sync')
    resetModule('chain')
    resetModule('label')
    migrationBrowser.resetLedger()
    supplementValues.value = {}
    activeKey.value = null
    await load()
    emit('changed')
    notice.value = { tone: 'ok', text: '已重置为示例数据：SYNC-2026-007（原文 007）与 SYNC-2026-CHECK（待核）已就位。' }
  } catch (error) {
    notice.value = { tone: 'err', text: error instanceof Error ? error.message : '重置失败' }
  }
}

onMounted(load)
</script>

<style scoped>
.migration-panel {
  margin: 18px 0 8px;
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 16px;
}
.panel-head { display: flex; justify-content: space-between; gap: 16px; align-items: flex-start; flex-wrap: wrap; }
.panel-title h3 { margin: 0 0 6px; font-size: 18px; }
.panel-desc { margin: 0; color: var(--muted); font-size: 13px; line-height: 1.7; max-width: 860px; }
.panel-desc code, .raw-count { font-family: 'IBM Plex Mono', ui-monospace, monospace; background: #eef3ee; border: 1px solid #cfdbd5; border-radius: 4px; padding: 1px 6px; font-size: 13px; }
.panel-notice { margin: 12px 0 0; padding: 9px 12px; border-radius: 8px; font-size: 13px; line-height: 1.6; }
.panel-notice.ok { background: #eaf6ec; color: #17633a; border: 1px solid #bfe3c8; }
.panel-notice.err { background: #fdeceb; color: #b42318; border: 1px solid #f3c2bd; }
.panel-notice.warn { background: #fdf3e3; color: #8a5300; border: 1px solid #f0d9ac; }
.receipt-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(380px, 1fr)); gap: 14px; margin-top: 14px; }
.receipt-card { border: 1px solid var(--border); border-radius: 10px; padding: 14px; background: #fcfdfc; display: flex; flex-direction: column; gap: 10px; }
.receipt-card.is-pending { border-color: #e7c98f; background: #fffdf7; }
.receipt-card.is-signed { border-color: #9ed3b0; background: #f8fdf9; }
.receipt-head { display: flex; justify-content: space-between; gap: 8px; align-items: flex-start; flex-wrap: wrap; }
.batch-code { font-weight: 700; font-size: 15px; }
.batch-key { display: block; font-size: 11px; color: var(--muted); font-family: monospace; }
.badges { display: flex; gap: 6px; flex-wrap: wrap; }
.badge { font-size: 12px; border-radius: 999px; padding: 2px 10px; border: 1px solid var(--border); background: #f1f5f9; color: #334155; white-space: nowrap; }
.badge.ok { background: #e7f6ec; border-color: #bfe3c8; color: #17633a; }
.badge.info { background: #e8f0fe; border-color: #c4d6f7; color: #1d4ed8; }
.badge.warn { background: #fdf3e3; border-color: #f0d9ac; color: #8a5300; }
.muted-badge { background: #f1f5f9; color: #64748b; }
.receipt-fields { margin: 0; display: grid; grid-template-columns: 132px 1fr; gap: 6px 10px; font-size: 13px; }
.receipt-fields dt { color: var(--muted); }
.receipt-fields dd { margin: 0; line-height: 1.55; word-break: break-word; }
.structured-count { font-family: 'IBM Plex Mono', monospace; font-size: 17px; color: #175849; }
.parse-hint { color: var(--muted); font-size: 12px; margin-left: 6px; }
.credential { display: flex; flex-direction: column; gap: 2px; }
.cred-no { font-family: monospace; font-weight: 700; color: #173c32; }
.cred-conclusion { color: #17633a; }
.muted { color: var(--muted); }
.verdict { margin: 0; padding: 8px 10px; border-radius: 8px; font-size: 13px; line-height: 1.6; border: 1px solid transparent; }
.verdict.success { background: #eaf6ec; border-color: #bfe3c8; color: #17633a; }
.verdict.warn { background: #fdf3e3; border-color: #f0d9ac; color: #8a5300; }
.verdict.muted { background: #f1f5f9; border-color: var(--border); color: #475569; }
.todo-list { margin: 0; padding-left: 0; list-style: none; font-size: 12.5px; display: flex; flex-direction: column; gap: 4px; }
.todo-list li { background: #f6f8f6; border-left: 3px solid #708c70; padding: 6px 8px; border-radius: 4px; line-height: 1.5; }
.todo-list li.done { opacity: 0.6; }
.todo-dot { color: #17633a; margin-right: 6px; }
.return-basis { background: #fff7ed; border: 1px dashed #e0b36b; border-radius: 8px; padding: 8px 10px; }
.return-line { margin: 0; font-size: 12.5px; line-height: 1.6; color: #7c4a03; }
.supplement-row { display: flex; gap: 8px; align-items: flex-end; }
.supplement-row label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--muted); flex: 1; }
.supplement-row input { border: 1px solid #9eafa4; border-radius: 6px; padding: 8px; font: inherit; }
.card-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: auto; }
.card-actions .btn { min-height: 36px; padding: 5px 10px; font-size: 13px; }
.receipt-modal { width: min(760px, 100%); }
.modal-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
.modal-head h3 { margin: 0; font-size: 17px; }
.receipt-detail-table { width: 100%; border-collapse: collapse; margin: 12px 0; font-size: 13px; }
.receipt-detail-table th, .receipt-detail-table td { border: 1px solid var(--border); padding: 8px 10px; text-align: left; vertical-align: top; }
.receipt-detail-table th { width: 120px; background: #e6ede7; color: #344e40; white-space: nowrap; }
.modal-section { margin-top: 14px; }
.modal-section h4 { margin: 0 0 6px; font-size: 14px; }
.modal-section ul { margin: 0; padding-left: 18px; font-size: 13px; line-height: 1.7; }
.event-timeline { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.event-timeline li { display: grid; grid-template-columns: 170px 120px 1fr; gap: 8px; font-size: 12.5px; border-bottom: 1px dashed var(--border); padding-bottom: 6px; line-height: 1.5; }
.event-at { color: var(--muted); font-family: monospace; }
.event-type { color: #175849; font-weight: 700; }
.event-detail { color: #334155; }
.modal-actions { margin-top: 16px; justify-content: flex-end; }
@media (max-width: 720px) {
  .receipt-grid { grid-template-columns: 1fr; }
  .receipt-fields { grid-template-columns: 1fr; }
  .receipt-fields dt { margin-top: 4px; }
  .event-timeline li { grid-template-columns: 1fr; gap: 2px; }
}
</style>
