# Kingfisher 架构设计

> 状态：v1（2026-09-23）。

## 1. 定位与形态

Kingfisher 是一款关系型数据库数据探索工具：提供直观的数据浏览、过滤与查询体验，让表间关系清晰可见。

一套代码，三种交付形态：

| 形态 | 说明 |
|---|---|
| 桌面客户端 | Wails v3，原生窗口 + 本地 IPC |
| Web 服务 | 单二进制，HTTP API + 内嵌静态资源 |
| Docker | 与 Web 同构，容器化交付 |

## 2. 设计原则

1. **传输中立**：业务代码不依赖具体传输框架；桌面 IPC 与 HTTP 均为薄适配层，可独立替换。
2. **驱动可插拔**：数据库方言差异（类型映射、元数据、分页）隔离在驱动层。v1 提供 MySQL 驱动。
3. **单二进制**：静态资源内嵌，交付与部署的最小单元是一个可执行文件。
4. **有界渲染**：大数据交互以虚拟滚动与分页为前提，资源占用由数据策略控制。
5. **统一错误模型**：错误以 `{code, params}` 跨层传递，多语言文案由前端解析。
6. **依赖最小化**：优先标准库，引入三方依赖须有明确理由。

## 3. 分层架构

```
┌─────────────────────────────────────────┐
│ 前端 SPA（Vue 3 + TypeScript）            │
├─────────────────────────────────────────┤
│ API SDK：统一调用界面，运行时选择传输       │
├───────────────┬─────────────────────────┤
│ 桌面 IPC 适配   │ HTTP 适配（API + SSE）   │
├───────────────┴─────────────────────────┤
│ 服务层：连接 / 元数据 / 查询 / 关系编排     │
├─────────────────────────────────────────┤
│ 驱动层：Driver 接口 + 方言实现             │
├─────────────────────────────────────────┤
│ 存储层：本地配置与历史（SQLite）            │
└─────────────────────────────────────────┘
```

### 3.1 Go 布局

```
cmd/
  kingfisher-desktop/     桌面入口：Wails 壳，仅装配
  kingfisher-server/      服务入口：HTTP 服务，仅装配

internal/
  domain/                 纯数据类型，零依赖：连接配置、元数据、外键、关系、
                          查询规格、结果、过滤表达式、错误码段
  filter/                 过滤表达式 → 方言 SQL 的参数化渲染（纯函数）
  driver/                 Driver / Conn 接口、驱动注册表、连接池管理
    mysql/                MySQL 驱动实现
  event/                  进程内事件总线：服务发布事件，传输层订阅转发
  service/                业务服务，按子域分包
    connection/           连接配置管理、连通测试、凭据装配
    metadata/             库 / 表 / 列 / 外键元数据
    query/                查询执行、分页、取消
    relation/             跨表关联编排、手工关系
    history/              查询历史
    preference/           用户偏好
  store/                  SQLite 存储与迁移
  secret/                 凭据存取：系统密钥库 / 主口令两种实现
  transport/
    wails/                桌面适配器：服务注册为 bindings，事件桥接
    http/                 HTTP 适配器：RPC 端点、SSE、静态资源
  app/                    组装根：依赖装配、服务注册表、生命周期
```

**依赖规则**（单向，不允许反向）：

```
domain     ← 不依赖任何兄弟包
filter     → domain
driver     → domain, filter
service/*  → domain, driver, store, secret, event
transport/*→ service 接口, domain（不接触 driver / store）
app        → 装配一切
```

配套约束：

1. `service/` 及以下禁止 import 传输框架与 `transport/`。
2. `domain/` 保持零依赖——它是跨层词汇表。
3. 可变全局状态仅允许出现在 `app/` 与 `driver/` 的连接池管理中，其余包为纯函数或显式传参。
4. 跨传输层的接口参数与返回值必须可序列化。

### 3.2 前端布局

```
frontend/src/
  api/              SDK：类型化调用与事件订阅
  components/ui/    基础组件库
  components/data/  数据组件：表格、树、JSON 视图
  features/         业务模块：连接 / 工作台 / 关系 / 设置
  stores/           状态管理
  locales/          多语言资源
  lib/              工具函数
```

主要依赖：Vite、Tailwind CSS、Pinia、vue-i18n、TanStack Table/Virtual、AntV X6、CodeMirror 6。

## 4. 关键机制

### 4.1 接口约定

- 方法统一命名 `<服务>.<方法>`，如 `connection.list`、`query.exec`。
- HTTP 形态提供统一 RPC 端点与 SSE 事件流；桌面形态复用同一服务注册表。
- 错误码按域分段（`conn.`、`driver.`、`query.` 等），前端持码表渲染多语言文案。
- 业务测试落在服务层，两个适配器共享同一契约测试。

### 4.2 驱动抽象

驱动以接口描述能力，方言差异不上溢：

```go
type Driver interface {
    Name() string
    Connect(ctx context.Context, cfg domain.ConnConfig) (Conn, error)
}

type Conn interface {
    Schemas(ctx context.Context) ([]domain.Schema, error)
    Tables(ctx context.Context, schema string) ([]domain.TableMeta, error)
    Columns(ctx context.Context, schema, table string) ([]domain.ColumnMeta, error)
    ForeignKeys(ctx context.Context, schema, table string) ([]domain.FK, error)
    Query(ctx context.Context, q domain.QuerySpec) (domain.Result, error)
    Close() error
}
```

查询输入为结构化过滤表达式，而非 SQL 字符串——方言生成与参数化在驱动内完成。

### 4.3 关联查询编排

跨表关联查询由服务层统一编排：依据外键关系与源行数据，向相关表发起有界查询并聚合返回，前端无需逐表请求。该路径的响应时延独立预算。

### 4.4 本地存储

- SQLite 单文件存储连接配置、手工关系、查询历史与偏好。
- 数据库凭据不落明文：桌面形态使用操作系统密钥库，Web 形态使用主口令加密。
- 数据模型预留多用户扩展字段。

### 4.5 构建与部署

- 构建标签区分桌面 / 服务两种入口，静态资源内嵌。
- Docker 采用多阶段构建，运行镜像仅含二进制。

## 5. 横切关注

### 5.1 多语言

文案全部由前端持有；服务端只返回错误码与参数。

### 5.2 测试

| 层 | 手段 |
|---|---|
| 过滤表达式 → SQL | 纯函数单测 |
| MySQL 驱动 | 容器化真实数据库集成测试 |
| 服务层 | 单测 + 假驱动 |
| 传输适配器 | 契约测试 |
| 前端 | 组件与状态单测（Vitest） |
| 端到端 | Playwright 关键路径 |

大数据量表格交互的性能基线纳入自动化回归测试。

### 5.3 安全

- SQL 参数化：查询条件以结构化表达式生成，值不拼接。
- v1 为只读探索，不提供数据变更路径。
- Web 形态默认仅监听本机，开放网络需显式配置。

## 6. v1 范围外

数据编辑、SSH 隧道、多用户与权限体系——见 ROADMAP 后续方向。
