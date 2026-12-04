/**
 * 浏览器环境的迁移服务单例：
 * - 台账走 window.localStorage（键见 LEDGER_STORAGE_KEY）；
 * - 业务行读写走既有本地数据层 local-store（field-sampler:entries）。
 * 领域与服务核心不依赖 DOM，Node 验证脚本用内存适配器复用同一套逻辑。
 */
import { listRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import {
  LEDGER_STORAGE_KEY,
  MigrationService,
  type KvStorage,
  type RowStore,
} from '@/api/migration-service'

const browserKv: KvStorage = {
  getItem(key: string): string | null {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return null
      return window.localStorage.getItem(key)
    } catch {
      return null
    }
  },
  setItem(key: string, value: string): void {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(key, value)
      }
    } catch {
      // 隐私模式/配额异常时退化为内存态，不阻断页面操作。
    }
  },
}

const browserRowStore: RowStore = {
  list(key: string): EntryRow[] {
    return listRows(key)
  },
  save(key: string, rows: EntryRow[]): void {
    saveRows(key, rows)
  },
}

export const migrationBrowser = new MigrationService(browserKv, browserRowStore)

export { LEDGER_STORAGE_KEY, MigrationService }
