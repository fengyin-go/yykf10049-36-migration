# 野外采样本

野外采样员离线记录采样点位和样品编号，封袋后拍照留证，回网后核对本机留存记录并同步提交。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 采样点位 | `location` | 采样点位 | 点位编号、经纬度值、海拔高度 |
| 样品登记 | `specimen` | 样品 | 样品编号、样品类型、采集深度 |
| 封袋记录 | `bag` | 封袋 | 封袋编号、含样品数、封袋时间 |
| 现场拍照 | `photo` | 照片 | 照片编号、拍摄时间、拍摄对象 |
| 路线记录 | `route` | 路线 | 路线编号、起点坐标、终点坐标 |
| 环境条件 | `env_cond` | 环境条件 | 记录时间、温度读数、湿度读数 |
| 地层描述 | `stratum` | 地层 | 描述编号、地层深度、岩性类型 |
| 工具管理 | `tool` | 工具 | 工具名称、规格型号、领用状态 |
| 污染防控 | `contamination` | 污染防控 | 防控编号、风险类型、防控措施 |
| 流转链条 | `chain` | 流转 | 流转编号、样品编号、交接人员 |
| 标签打印 | `label` | 标签 | 标签编号、标签格式、打印数量 |
| 保存条件 | `preserve` | 保存条件 | 条件编号、温度范围、湿度范围 |
| 出发清单 | `checklist` | 出发清单 | 清单编号、任务区域、装备项目 |
| 回网同步 | `sync` | 回网同步 | 同步批次、同步时间、同步条数 |
| 平行样品 | `duplicate` | 平行样 | 平行编号、原始样品、采样比例 |
| 盲样插入 | `blind` | 盲样 | 盲样编号、插入批次、插入位置 |
| 钻孔记录 | `borehole` | 钻孔 | 钻孔编号、开孔直径、终孔深度 |
| 水样采集 | `water_sample` | 水样 | 水样编号、采样深度、浊度值NTU |
| 气体检测 | `gas` | 气体检测 | 检测位置、气体类型、浓度读数 |
| 地质素描 | `geo_desc` | 地质素描 | 素描编号、素描对象、岩石类型 |

## 回网同步：旧版文本条数 → 保留原文的结构化数量（S11）

`回网同步（sync）` 模块在通用工作台之外提供了迁移回执面板
（`frontend/src/views/modules/SyncMigrationPanel.vue`），`流转链条（chain）`
模块提供同步计数交接凭证核对面板（`frontend/src/views/modules/ChainHandoverPanel.vue`），
纯领域规则在 `frontend/src/domain/sync-migration.ts`，持久化与并发仲裁在
`frontend/src/api/migration-service.ts`（浏览器单例 `migration-browser.ts`）。

核心口径：

- 旧字段 `同步条数` 原样保留：纯数字原文（含前导零，如 `007`）解析为实际数值 `7`，
  原文与数值在回执、凭证、主表镜像字段中都可查；非纯数字旧值（如 `待核`）
  保留原字段与「待核」状态，结构化数量为 `null`，**任何路径都不会计成 0 或已核对**。
- 第一次迁移为每个批次生成结构化数量草稿与「同步计数交接凭证」（凭证号如
  `HZ-SYNC-2026-007`，结论如「凭证显示原007，交接按 7 核对」）。迁移幂等，重复执行不产生第二份表示。
- 存量批次在流转链条凭凭证「核对实收」，结果追加到原批次待办并镜像回链条行；
  待核批只能先「退回待核」，首次退回记录永久保留使用旧原文的依据
  （`首次退回依据：旧原文「待核」…`），经办在回网同步「补齐数量」后才能核对与签认。
- 旧版标签页的迟到「标签确认」（种子标签 `LABE-007` 关联 `SYNC-2026-007`，
  打印数量原文 `007`）经通用标签动作或回执上的模拟按钮进入同一仲裁：
  数量一致时承接为「已作为 7 条承接进结构化计数草稿」；不一致或无法核对时
  留为「待新版再确认」。批次身份以 `同步批次` 编号为规范键（`批次键` 仅别名），
  旧页写入或迟到确认都只能命中原批，不会覆盖已保存的结构化表示或写到另一个批。
- 服务层按批次串行锁 + `revision` 提交，旧确认与第一次迁移并发、两个签认并发时，
  台账只允许一个最终确认槽位（重复签认返回 `ALREADY_FINALIZED`，重复旧确认幂等忽略）。
- 新版经办「复核并签认」是全批唯一的最终确认；签认后 sync 行状态同步为 `已确认`。

S11 示例种子（首次打开或「重置示例数据」后就位）：

| 模块 | 记录 | 关键值 |
| --- | --- | --- |
| sync | `SYNC-2026-007` | 旧原文 `007` → 结构化数量 `7` |
| sync | `SYNC-2026-CHECK` | 旧原文 `待核`，退回后可补齐（验证脚本补 8） |
| chain | `CHAIN-H007` / `CHAIN-CHECK` | 分别关联上述两批的凭证核对单 |
| label | `LABE-007` | 旧页提交的 007 批标签，确认在迁移后迟到 |

上线前验证（零额外依赖，使用仓库自带 esbuild 打包运行）：

```bash
cd frontend
npm run verify:migration   # 或仓库根目录 make verify
```

该脚本用真实 `seed.ts` 与内存存储跑 113 条断言，覆盖 007→7 凭证、待核不结 0、
两种回执去向、并发唯一最终确认、跨批防覆盖、退回依据/补齐/核对同步，以及真实
`local-service.runAction('label', ...)` 钩子全链路。另有一套 jsdom +
`@vue/test-utils` 的交互冒烟（在仓外临时目录运行）覆盖三个页面点击流程。
浏览器控制台还可通过 `window.__FIELD_SAMPLER__.migration` 直接驱动服务。

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `field-sampler:entries` 这一项，或调用 `resetModule(模块)`。
