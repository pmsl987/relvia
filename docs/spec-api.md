# 接口规范（spec-api）

> 前端与服务层之间的唯一通信契约。规范一旦随版本发布，方法名与错误码视为对外承诺，破坏性变更需升主版本。

## 1. 调用模型

- 方法统一命名 `<服务>.<方法>`，全小写，如 `connection.list`、`query.exec`、`relation.lookup`。
- 参数为单一对象，字段 snake_case。
- 前端经统一 SDK 调用，运行时自动选择通道：

| 通道 | 载体 | 说明 |
|---|---|---|
| 桌面 | Wails bindings（IPC） | 结构体方法直调，按全限定名解析 |
| 浏览器 | `POST /rpc` | 请求 `{method, params}`，响应 `{ok, data}` 或 `{ok: false, error}` |

## 2. 错误模型

```json
{ "code": "query.failed", "params": { "table": "users" }, "detail": "..." }
```

- `code`：稳定标识，前端持码表翻译为多语言文案；`detail` 仅面向开发者，不做翻译。
- HTTP 状态语义：`200 + ok:false` 表示业务错误；`4xx/5xx` 仅表示传输层错误（解析失败、不可达等），二者不混用。
- 桌面通道错误经结构化序列化传递，形状与上表一致。
- 错误码段位：

| 段 | 归属 |
|---|---|
| `system.*` | 运行信息 |
| `conn.*` | 连接配置 |
| `driver.*` | 数据库驱动（拨号、方言、元数据） |
| `query.*` | 查询执行 |
| `relation.*` | 关联编排 |
| `store.*` | 本地存储 |
| `auth.*` | 访问控制（Web 形态） |
| `rpc.*` | 协议层自身 |

## 3. 数据形状与分页

单次查询响应硬上界 **1000 行**，超出由分页获取。

```json
{
  "columns": [{ "name": "id", "type": "int", "nullable": false }],
  "rows": [[1, "alpha", null], [2, "beta", "{}"]],
  "total": 81234,
  "page": { "offset": 0, "limit": 1000 },
  "elapsed_ms": 42
}
```

- 列式紧凑编码：`columns` 为列元数据，`rows` 为二维数组。
- 单元格为 JSON 标量；`null` 表示 SQL NULL。
- 大文本（超过 200 字符）在单元格中仅携带预览，完整内容按需经详情请求获取。
- `total` 为近似计数，可能缺省（代价敏感场景跳过 COUNT）。
- 深翻页走游标（keyset）通道：请求携带 `cursor: { columns, values }`（上一页最后一行在排序键上的取值）时，WHERE 追加行构造器谓词 `(\`a\`, \`b\`) > (?, ?)`（DESC 为 `<`）并忽略 `offset`——页深不影响查询成本。要求：`order` 非空、游标列与排序前缀一致、游标值不含 `null`、不与 `include_total` 组合（违反返回 bad params）。无稳定排序键时回退 `offset` 窗口。

### 单元格编码规则

行数据单元格按列类型编码，前端依据列元数据解释：

| 列类型 | 编码 | 理由 |
|---|---|---|
| 整数（值域在 ±2⁵³ 内） | JSON number | JS 安全整数范围 |
| 整数（可能超出 ±2⁵³，如 BIGINT） | string | 避免 JS 静默精度丢失 |
| DECIMAL / NUMERIC | string | 保留精确十进制 |
| 日期 / 时间 / 日期时间 | string，`YYYY-MM-DD HH:MM:SS`（亚秒按列精度追加） | 与数据库显示习惯一致 |
| 浮点、布尔、NULL | 原生 JSON 类型 | — |
| 二进制（BLOB） | `{ "binary": <字节数> }` 占位标记，载荷不过 wire；前端渲染为只读占位文本（如 `(binary 45 B)`） | 与 NULL 可区分；导出路径仍按 NULL |

字符串化的数值列：显示无需转换；排序、聚合等数值运算由前端按需解析。

## 4. 自由语句通道

`query.exec_sql`（`{ conn_id, sql, query_id? }`）执行单条语句，返回与 `query.exec` 相同的 `Result` 形状：

- 单语句执行，驱动侧 `multiStatements=false` 强制固定（堆叠语句报错）；
- 语句级防线是服务器账号权限，客户端不拦截写语句；
- 连接可选只读：`ConnConfig.ReadOnly` 拨号时置 `transaction_read_only=1`，服务器侧拒绝写语句，默认可写；
- 结果行数上界 1000，超出时读取提前停止并置 `truncated: true`（语句本身保持原样，不注入 LIMIT）。

## 5. 查询取消

- 请求可携带客户端生成的 `query_id`。
- `query.cancel({query_id})` 取消在途请求；被取消的调用返回错误码 `query.cancelled`。
- `query.apply_changes` 携带 `query_id` 时同样可被 `query.cancel` 取消：进行中的事务整体回滚，不会部分提交。
- `structure.plan` / `structure.apply` 携带 `query_id` 时同样可被 `query.cancel` 取消；apply 的取消只中断未执行的语句，已执行语句随 DDL 隐式提交落地（服务端返回 `query.cancelled`，已落地部分以活表为准）。
- 桌面与浏览器两通道行为一致，不依赖传输层的隐式断连感知。

## 6. 事件

- 事件命名 `<域>.<主题>`，如 `query.progress`。
- 浏览器走 `GET /events`（SSE）；桌面走原生事件，同名同载荷。

## 7. 服务清单（v1）

| 服务 | 方法 | 说明 |
|---|---|---|
| system | ping | 存活与版本 |
| connection | list / save / delete / test | 连接配置管理（save 为 upsert 语义：空 ID 创建、有 ID 更新）、连通测试 |
| metadata | schemas / tables / columns / foreign_keys / table_info | 库表列与外键元数据；table_info 返回单表存储统计与索引清单 |
| query | exec / exec_sql / apply_changes / cancel / export | 结构化查询、自由语句执行与取消、编辑缓冲单事务提交、全量结果流式导出到文件 |
| relation | lookup / list / save / delete | 关联编排与手工关系 |
| structure | plan / apply | 表结构变更：草稿到语句计划（分级与预检）、确认哈希校验后的顺序执行（失败即停、逐条上报） |
| history | list / clear | 查询历史 |
| preference | get / set | 偏好 |

## 8. 表结构变更（structure）

- 输入是结构化草稿，不是 SQL：`columns[]` 每行带 `origin`（所编辑的活列名；空 = 新列；改名 = `name` 与 `origin` 不同）与五个属性（name / type / nullable / default / comment）；`table_comment` 出现时表示表注释也参与编辑。客户端永不拼 DDL，语句由服务端对着 information_schema 活状态渲染。
- `default` 三态：缺省 = 无子句；`"NULL"` = DEFAULT NULL（可空列上与缺省同义——两种服务器拼写归一）；`""` = DEFAULT ''。
- `structure.plan` 返回 `statements[]`（每条含 `kind`、`sql`、`tier`、`prechecks[]`）、`worst_tier`、`confirm_hash`。`tier` ∈ instant（元数据级）/ rebuild（重建）/ data_loss（可能丢数据）；plan 是纯审查通道，不执行任何语句；data_loss 语句的 `prechecks` 携带风险计数（超长行数 / NULL 行数，均由用户发起的全表 COUNT 产生）。
- `structure.apply` 携带与所审计划相同的草稿与 `confirm_hash`：服务端重新对活状态 plan，哈希不一致返回 `structure.drifted`（活表在审查后变动，需重新出账单）；一致则按序执行，第一条失败即停，结果逐条上报（`applied` / `failed` / `skipped`），失败条带编码错误载荷（`reason`、`err_code`）。执行结果按数据返回，不按错误——DDL 隐式提交，已执行语句不可回滚。
- 错误码：`structure.plan_failed`（无法对活表出计划：非基表、表不存在等）、`structure.plan_conflict`（草稿与活表冲突：origin 列消失、改名撞名、生成列提交编辑、名称演化冲突）、`structure.drifted`（见上）。
- 生成列（`extra` 含 GENERATED）双侧只读：客户端锁定编辑，服务端 plan 拒绝——锁是便利，拒绝是护栏。

## 9. 连接生命周期（实现约定）

连接池由驱动层统一管理：按连接配置维护 `sql.DB` 池，空闲超时回收，连接配置变更时失效重建。服务层不直接持有数据库连接。

## 10. 缓存与版本

- 静态资源以内容哈希命名，长缓存；`index.html` 不缓存。
- 客户端以 `system.ping` 返回的版本号检测前后端偏斜（浏览器缓存旧页面访问新服务的窗口），提示刷新。

## 11. 文件导出

`query.export`（`{ conn_id, schema, table, where?, order?, format, path, options?, query_id? }`）将当前筛选与排序下的全部匹配行流式写入本地文件，返回 `{ rows_written }`。

- `format` 取 `csv` 或 `json`；`path` 为前端保存对话框取得的绝对路径，服务端不做 UI。
- `options` 调节编码（全部可选，缺省 = 快捷路径的固定规则）：

| 字段 | 取值 | 缺省 | 适用 |
|---|---|---|---|
| `delimiter` | `,` `;` `\t` | `,` | CSV |
| `null_literal` | `\N` `NULL` `EMPTY`（空字段） | `\N` | CSV |
| `formula_guard` | 布尔 | `true` | CSV |
| `bom` | 布尔 | `true` | CSV |
| `header` | 布尔 | `true` | CSV |
| `indent` | 布尔（缩进展开，否则每行一条紧凑记录） | `false` | JSON |

- 分页与查询通道一致：有稳定排序走游标 keyset 逐页拉取，排序键含 NULL 或无排序时回退 offset 窗口；内存占用恒为一页（1000 行）。
- 取消语义同 `query.exec`：`query.cancel` 中止循环并删除半成品文件；任何失败同样清理后返回错误。
- BLOB 列按 NULL 导出（预览编码未定义，见 §3）。

### 导出编码

CSV 与 JSON 由两份实现（Go 写入器 / 前端编码器）共同遵守以下规则，双方各以护栏测试钉住：

- CSV 遵循 RFC 4180：含逗号 / 引号 / 换行的字段加引号、内部引号翻倍；分隔符 `,`；行尾 CRLF；文件以 UTF-8 BOM 开头（Windows Excel 直开不乱码）；首行为列名。
- NULL 与空串可辨：CSV 中 NULL → 字面 `\N`、空串 → 空字段（MySQL `SELECT INTO OUTFILE` 惯例）；JSON 中 NULL → `null`、空串 → `""`。
- 公式注入防护（仅 CSV）：值以 `= + - @` 开头时前置 `'`，电子表格打开时不作为公式执行。
- JSON 为记录数组 `[{列名: 值}]`，每条记录一行、保持列序；值类型遵循 §3 单元格编码规则。
