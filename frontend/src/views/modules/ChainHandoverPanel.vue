<template>
  <section class="chain-panel" data-testid="chain-handover-panel">
    <div class="panel-head">
      <div class="panel-title">
        <h3>流转链条 · 同步计数交接凭证核对</h3>
        <p class="panel-desc">
          存量批次继续凭回网同步签发的<strong>同步计数交接凭证</strong>核对实收，核对结果同步回原批次待办。
          凭证保留旧原文（<code>007</code>）与结构化数量（<strong>7</strong>）；旧原文为
          <code>待核</code> 的批次<strong>不能据此结为 0 条</strong>，先退回待核、保留首次退回依据，补齐数量后再办。
        </p>
      </div>
    </div>

    <div class="chain-summary" data-testid="chain-summary">
      <span class="sum-chip">凭证可核对：<strong data-testid="chain-summary-ready">{{ summary.ready }}</strong></span>
      <span class="sum-chip warn">待核批：<strong data-testid="chain-summary-pending">{{ summary.pending }}</strong></span>
      <span class="sum-chip ok">已核对一致：<strong data-testid="chain-summary-matched">{{ summary.matched }}</strong></span>
      <span class="sum-chip">已退回待核：<strong data-testid="chain-summary-returned">{{ summary.returned }}</strong></span>
    </div>

    <p v-if="globalNotice" class="panel-notice" :class="globalNotice.tone" data-testid="chain-panel-message">
      {{ globalNotice.text }}
    </p>

    <div class="chain-grid">
      <article
        v-for="r in receipts"
        :key="r.batchKey"
        class="chain-card"
        :class="{ 'is-pending': r.structuredValue === null, 'is-matched': r.reconciliation.status === 'matched' }"
        :data-testid="`chain-card-${r.batchKey}`"
        :data-batch-key="r.batchKey"
      >
        <header class="chain-card-head">
          <div>
            <span class="batch-code">{{ r.batchCode }}</span>
            <span class="chain-ref" v-if="r.chainRef">关联流转单：{{ r.chainRef.code }}</span>
            <span class="chain-ref muted" v-else>未登记流转单</span>
          </div>
          <span class="badge" :class="r.credentialStatus === '待核' || !r.credentialNo ? 'warn' : 'ok'">
            凭证：{{ r.credentialNo ?? '未签发' }}
          </span>
        </header>

        <div class="credential-strip" :data-testid="`chain-credential-${r.batchKey}`">
          <div class="cred-cell">
            <span class="cred-label">凭证原条数（旧原文）</span>
            <code class="cred-raw" :data-testid="`chain-raw-${r.batchKey}`">{{ r.rawCount }}</code>
          </div>
          <div class="cred-arrow">→</div>
          <div class="cred-cell">
            <span class="cred-label">交接核对数量</span>
            <strong class="cred-value" :data-testid="`chain-value-${r.batchKey}`">
              {{ r.structuredValue === null ? '待核（非 0）' : r.structuredValue }}
            </strong>
          </div>
          <div class="cred-conclusion" :data-testid="`chain-conclusion-${r.batchKey}`">{{ r.credentialConclusion ?? '请先在回网同步执行第一次迁移' }}</div>
        </div>

        <div v-if="r.returns.length" class="return-basis" :data-testid="`chain-return-basis-${r.batchKey}`">
          <p v-for="ret in r.returns" :key="ret.seq" class="return-line">
            <strong>首次退回依据（第 {{ ret.seq }} 次退回，使用旧原文）：</strong>{{ ret.basisText }}
          </p>
        </div>

        <div class="reconcile-row">
          <label class="actual-field">
            <span>实际实收数量</span>
            <input
              v-model="actualValues[r.batchKey]"
              type="number"
              min="0"
              step="1"
              :data-testid="`chain-actual-${r.batchKey}`"
              :placeholder="r.structuredValue === null ? '待核批须先补齐' : `默认凭证数量 ${r.structuredValue}`"
              :disabled="!r.canReconcile"
            />
          </label>
          <button
            class="btn primary"
            type="button"
            :data-testid="`chain-reconcile-${r.batchKey}`"
            :disabled="!r.canReconcile || busyKey === r.batchKey"
            @click="reconcile(r)"
          >
            凭凭证核对实收
          </button>
          <button
            class="btn"
            type="button"
            :data-testid="`chain-return-${r.batchKey}`"
            :disabled="!r.canReturn || busyKey === r.batchKey"
            @click="returnPending(r)"
          >
            退回待核
          </button>
        </div>

        <p v-if="cardNotices[r.batchKey]" class="card-result" :class="cardNotices[r.batchKey].tone" :data-testid="`chain-result-${r.batchKey}`">
          {{ cardNotices[r.batchKey].text }}
        </p>
        <p v-else-if="r.reconciliation.message" class="card-result muted-result" :data-testid="`chain-result-${r.batchKey}`">
          {{ r.reconciliation.message }}
        </p>

        <ul v-if="r.todos.length" class="todo-list" :data-testid="`chain-todos-${r.batchKey}`">
          <li v-for="todo in r.todos.filter((t) => t.source === 'chain')" :key="todo.id">{{ todo.text }}</li>
        </ul>
      </article>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import { migrationBrowser } from '@/api/migration-browser'
import type { ReceiptVM } from '@/api/migration-service'

const emit = defineEmits<{ (event: 'changed'): void }>()

const receipts = ref<ReceiptVM[]>([])
const actualValues = ref<Record<string, string>>({})
const cardNotices = ref<Record<string, { tone: 'ok' | 'err' | 'warn'; text: string }>>({})
const globalNotice = ref<{ tone: 'ok' | 'err' | 'warn'; text: string } | null>(null)
const busyKey = ref('')

const summary = computed(() => ({
  ready: receipts.value.filter((r) => r.structuredValue !== null && r.credentialNo).length,
  pending: receipts.value.filter((r) => r.structuredValue === null).length,
  matched: receipts.value.filter((r) => r.reconciliation.status === 'matched').length,
  returned: receipts.value.filter((r) => r.reconciliation.status === 'returned').length,
}))

async function load() {
  receipts.value = migrationBrowser.listReceipts()
  for (const r of receipts.value) {
    if (actualValues.value[r.batchKey] === undefined && r.structuredValue !== null) {
      actualValues.value[r.batchKey] = String(r.structuredValue)
    }
  }
}

async function reconcile(r: ReceiptVM) {
  busyKey.value = r.batchKey
  delete cardNotices.value[r.batchKey]
  try {
    // type="number" 的 v-model 在 Vue 中可能给出 number，统一转字符串。
    const raw = String(actualValues.value[r.batchKey] ?? '').trim()
    const actual = raw === '' ? null : Number(raw)
    const result = await migrationBrowser.reconcileChain(r.batchKey, Number.isNaN(actual ?? NaN) ? null : actual, r.chainRef?.code ?? null)
    cardNotices.value[r.batchKey] = {
      tone: result.ok ? 'ok' : 'err',
      text: result.message,
    }
    globalNotice.value = result.ok
      ? { tone: 'ok', text: `${r.batchCode} 核对完成，结果已同步到原批次待办。` }
      : { tone: 'err', text: result.message }
    await load()
    emit('changed')
  } catch (error) {
    cardNotices.value[r.batchKey] = { tone: 'err', text: error instanceof Error ? error.message : '核对失败' }
  } finally {
    busyKey.value = ''
  }
}

async function returnPending(r: ReceiptVM) {
  busyKey.value = r.batchKey
  try {
    const result = await migrationBrowser.returnToPending(r.batchKey, {
      actor: '流转链条·赵核链',
      reason: '凭证数量无法核对，退回原批次补齐数量后再办',
    })
    cardNotices.value[r.batchKey] = { tone: result.ok ? 'warn' : 'err', text: result.message }
    globalNotice.value = {
      tone: result.ok ? 'warn' : 'err',
      text: result.ok ? `${r.batchCode} 已退回待核，首次退回使用旧原文「${r.rawCount}」的依据已保留。` : result.message,
    }
    await load()
    emit('changed')
  } catch (error) {
    cardNotices.value[r.batchKey] = { tone: 'err', text: error instanceof Error ? error.message : '退回失败' }
  } finally {
    busyKey.value = ''
  }
}

onMounted(load)
</script>

<style scoped>
.chain-panel { margin: 18px 0 8px; background: #fff; border: 1px solid var(--border); border-radius: 12px; padding: 16px; }
.panel-head { display: flex; justify-content: space-between; gap: 16px; align-items: flex-start; flex-wrap: wrap; }
.panel-title h3 { margin: 0 0 6px; font-size: 18px; }
.panel-desc { margin: 0; color: var(--muted); font-size: 13px; line-height: 1.7; max-width: 900px; }
.panel-desc code { font-family: 'IBM Plex Mono', monospace; background: #eef3ee; border: 1px solid #cfdbd5; border-radius: 4px; padding: 1px 6px; }
.chain-summary { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 12px; }
.sum-chip { font-size: 13px; background: #f1f5f9; border: 1px solid var(--border); border-radius: 999px; padding: 5px 14px; }
.sum-chip strong { font-family: 'IBM Plex Mono', monospace; margin-left: 4px; }
.sum-chip.ok { background: #eaf6ec; border-color: #bfe3c8; color: #17633a; }
.sum-chip.warn { background: #fdf3e3; border-color: #f0d9ac; color: #8a5300; }
.panel-notice { margin: 12px 0 0; padding: 9px 12px; border-radius: 8px; font-size: 13px; line-height: 1.6; }
.panel-notice.ok { background: #eaf6ec; color: #17633a; border: 1px solid #bfe3c8; }
.panel-notice.err { background: #fdeceb; color: #b42318; border: 1px solid #f3c2bd; }
.panel-notice.warn { background: #fdf3e3; color: #8a5300; border: 1px solid #f0d9ac; }
.chain-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(420px, 1fr)); gap: 14px; margin-top: 14px; }
.chain-card { border: 1px solid var(--border); border-radius: 10px; padding: 14px; background: #fcfdfc; display: flex; flex-direction: column; gap: 10px; }
.chain-card.is-pending { border-color: #e7c98f; background: #fffdf7; }
.chain-card.is-matched { border-color: #9ed3b0; background: #f8fdf9; }
.chain-card-head { display: flex; justify-content: space-between; gap: 8px; align-items: flex-start; flex-wrap: wrap; }
.batch-code { font-weight: 700; font-size: 15px; }
.chain-ref { display: block; font-size: 12px; color: #344e40; margin-top: 2px; }
.muted { color: var(--muted); }
.badge { font-size: 12px; border-radius: 999px; padding: 2px 10px; border: 1px solid var(--border); background: #f1f5f9; color: #334155; white-space: nowrap; }
.badge.ok { background: #e7f6ec; border-color: #bfe3c8; color: #17633a; }
.badge.warn { background: #fdf3e3; border-color: #f0d9ac; color: #8a5300; }
.credential-strip { display: grid; grid-template-columns: 1fr auto 1fr; gap: 10px; align-items: center; border: 1px solid var(--border); border-radius: 8px; padding: 10px; background: #f6f8f6; }
.cred-cell { display: flex; flex-direction: column; gap: 2px; }
.cred-label { font-size: 11px; color: var(--muted); }
.cred-raw { font-family: 'IBM Plex Mono', monospace; font-size: 20px; font-weight: 700; color: #192e27; }
.cred-value { font-family: 'IBM Plex Mono', monospace; font-size: 22px; color: #175849; }
.cred-arrow { font-size: 20px; color: #708c70; }
.cred-conclusion { grid-column: 1 / -1; font-size: 12.5px; color: #17633a; line-height: 1.5; }
.return-basis { background: #fff7ed; border: 1px dashed #e0b36b; border-radius: 8px; padding: 8px 10px; }
.return-line { margin: 0; font-size: 12.5px; line-height: 1.6; color: #7c4a03; }
.reconcile-row { display: flex; gap: 8px; align-items: flex-end; flex-wrap: wrap; }
.actual-field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--muted); flex: 1; min-width: 150px; }
.actual-field input { border: 1px solid #9eafa4; border-radius: 6px; padding: 8px; font: inherit; }
.actual-field input:disabled { background: #f1f5f9; color: #94a3b8; }
.reconcile-row .btn { min-height: 40px; }
.card-result { margin: 0; font-size: 13px; line-height: 1.6; padding: 8px 10px; border-radius: 8px; }
.card-result.ok { background: #eaf6ec; color: #17633a; }
.card-result.err { background: #fdeceb; color: #b42318; }
.card-result.warn { background: #fdf3e3; color: #8a5300; }
.muted-result { background: #f1f5f9; color: #475569; }
.todo-list { margin: 0; padding-left: 0; list-style: none; font-size: 12.5px; display: flex; flex-direction: column; gap: 4px; }
.todo-list li { background: #f6f8f6; border-left: 3px solid #708c70; padding: 6px 8px; border-radius: 4px; line-height: 1.5; }
@media (max-width: 720px) {
  .chain-grid { grid-template-columns: 1fr; }
  .credential-strip { grid-template-columns: 1fr; }
  .cred-arrow { transform: rotate(90deg); }
}
</style>
