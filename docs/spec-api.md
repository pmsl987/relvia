# 接口规范（spec-api）

> 前端与服务层之间的唯一通信契约。规范一旦随版本发布，方法名与错误码视为对外承诺，破坏性变更需升主版本。

## 1. 调用模型

- 方法统一命名为 `<服务>.<方法>`，全部小写，例如 `connection.list`、`query.exec`、`relation.lookup`。
- 参数是一个对象，字段使用 snake_case 命名。
- 前端通过统一 SDK 发起调用，SDK 在运行时自动选择通道：

| 通道 | 载体 | 说明 |
|---|---|---|
| 桌面 | Wails bindings（IPC） | 直调结构体方法，按全限定名解析 |
| 浏览器 | `POST /rpc` | 请求体为 `{method, params}`，响应体为 `{ok, data}` 或 `{ok: false, error}` |

## 2. 错误模型

```json
{ "code": "driver.query_failed", "params": {}, "detail": "Error 1064 ..." }
```

- `code` 是稳定的标识，前端用它对错误分类处理。`detail` 是原始错误文本，未经过翻译。
- HTTP 状态语义：`200 + ok:false` 表示业务错误；`4xx/5xx` 只表示传输层错误（解析失败、服务不可达等）。这两类语义不混用。
- 桌面通道的错误经过结构化序列化传递，结构与上表一致。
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

## 3. 数据结构与分页

单次查询响应的行数硬上界是 **1000 行**，超出部分通过分页获取。

```json
{
  "columns": [{ "name": "id", "type": "int", "nullable": false }],
  "rows": [[1, "alpha", null], [2, "beta", "{}"]],
  "total": 81234,
  "page": { "offset": 0, "limit": 1000 },
  "elapsed_ms": 42
}
```

- 响应采用列式紧凑编码：`columns` 是列元数据，`rows` 是二维数组。
- 单元格是 JSON 标量；`null` 表示 SQL NULL。
- 大文本（超过 200 字符）在单元格中只带预览，完整内容由前端按需通过详情请求获取。
- `total` 是近似计数，可能缺省（在代价敏感的场景中跳过 COUNT）。
- 深翻页使用游标（keyset）通道：当请求附带 `cursor: { columns, values }`（即上一页最后一行在排序键上的取值）时，服务端在 WHERE 中追加行构造器谓词 `(\`a\`, \`b\`) > (?, ?)`（DESC 情形为 `<`），并忽略 `offset`，因此页深不影响查询成本。使用条件：`order` 非空、游标列与排序前缀一致、游标值不含 `null`、不与 `include_total` 组合；违反条件时返回 bad params。当不存在稳定排序键时，回退为 `offset` 窗口。

### 单元格编码规则

行数据单元格按列类型编码，前端依据列元数据解释：

| 列类型 | 编码 | 理由 |
|---|---|---|
| 整数（值域在 ±2⁵³ 内） | JSON number | JS 安全整数范围 |
| 整数（可能超出 ±2⁵³，如 BIGINT） | string | 避免 JS 静默精度丢失 |
| DECIMAL / NUMERIC | string | 保留精确十进制 |
| 日期 / 时间 / 日期时间 | string，`YYYY-MM-DD HH:MM:SS`（亚秒按列精度追加） | 与数据库显示习惯一致 |
| 浮点、布尔、NULL | 原生 JSON 类型 | — |
| 二进制（BLOB） | `{ "binary": <字节数> }` 占位标记，载荷不随响应传输；前端渲染为只读占位文本（如 `(binary 45 B)`） | 与 NULL 可区分；导出路径仍按 NULL |

字符串化的数值列：显示时无需转换；排序、聚合等数值运算由前端按需解析。

## 4. 自由语句通道

`query.exec_sql`（`{ conn_id, sql, schema?, row_cap?, query_id? }`）执行单条语句，返回与 `query.exec` 相同的 `Result` 结构；`schema` 是语句的会话当前库（未限定名称的表在该库中解析），`row_cap` 覆盖默认行数上界：

- 只执行单条语句，驱动侧强制固定 `multiStatements=false`（堆叠多条语句时报错）；
- 语句级防线是服务器账号权限，客户端不拦截写语句；
- 连接可选只读：`ConnConfig.ReadOnly` 在拨号时置 `transaction_read_only=1`，默认可写。该开关由服务器拒绝 DML；它不约束 DDL，DDL 的隐式提交发生在事务模式之外。
- 结果行数上界为 1000，超出时读取提前停止并置 `truncated: true`（语句保持原样，不注入 LIMIT）。

## 5. 查询取消

- 请求可以附带客户端生成的 `query_id`。
- `query_id` 在服务端独占：同一 id 在执行期间再次注册会被拒绝，返回错误码 `query.id_conflict`。
- `query.cancel({query_id})` 取消在途请求；被取消的调用返回错误码 `query.cancelled`。
- `query.apply_changes` 附带 `query_id` 时同样可以被 `query.cancel` 取消：进行中的事务整体回滚，不会部分提交。
- `structure.apply` 附带 `query_id` 时同样可以被 `query.cancel` 取消；apply 的取消只中断尚未执行的语句，已执行语句随 DDL 隐式提交生效（服务端返回 `query.cancelled`，已生效部分以服务器当前状态为准）。
- 读通道（`query.exec` / `query.exec_sql` / `query.export`）持有租约：客户端通过 `query.renew({query_ids})` 周期性续期；距上次续期超过超时窗口后，服务端回收该查询（返回 `query.cancelled`）。写通道与未实现续期的调用方没有租约，因此不在回收范围内。
- 取消的中止由服务端执行：驱动按各自机制向服务器终止正在执行的语句（MySQL 为 KILL QUERY）；语句中止后，连接的清理与回滚路径不变。
- 桌面与浏览器两个通道行为一致，不依赖传输层的隐式断连感知。

## 6. 服务清单（v1）

| 服务 | 方法 | 说明 |
|---|---|---|
| system | ping | 存活与版本 |
| connection | list / save / delete / test | 连接配置管理（save 为 upsert 语义：空 ID 创建、有 ID 更新）、连通测试 |
| metadata | schemas / tables / columns / foreign_keys / table_info | 库、表、列与外键元数据；table_info 返回单表存储统计、索引清单与外键约束聚合（`foreign_key_constraints` 含列清单、被引用的表与列、ON UPDATE / ON DELETE 动作，均用数据库原词） |
| query | exec / exec_sql / apply_changes / cancel / renew / export | 结构化查询、自由语句执行与取消、编辑缓冲单事务提交、读查询租约续期、全量结果流式导出到文件 |
| relation | lookup / list / save / delete | 关联编排与手工关系 |
| structure | plan / apply | 表结构变更：从草稿生成语句计划（分级）、确认哈希校验通过后按序执行（失败即停、逐条上报） |

## 7. 表结构变更（structure）

- 输入是结构化草稿，不是 SQL：`columns[]` 每行带有 `origin`（被编辑的现有列名；空 = 新列；改名 = `name` 与 `origin` 不同）和六个属性（name / type / nullable / default / comment / primary）；`table_comment` 出现时表示表注释也参与编辑。客户端不拼接 DDL，语句由服务端基于 information_schema 的当前状态渲染。
- `primary` 标记该行属于草稿的主键：全体被标记的行（按草稿次序、终名）构成目标键，多行即复合键。服务端比对目标键与存活成员（当前键成员按其认领行的终名），相等则不渲染键子句（改名随列带入）；不相等则渲染 `DROP PRIMARY KEY` 与/或 `ADD PRIMARY KEY (成员…)` 子句。主键列按服务器规则强制 NOT NULL：`nullable` 与 `primary` 同为真时按 NOT NULL 渲染。键列被删除时随列一起离开目标定义，不单独渲染 DROP。自增列在目标定义中必须保有主键位置（`pk_auto_increment` 冲突）。
- `default` 为三态：缺省 = 无子句；`"NULL"` = DEFAULT NULL（在可空列上与缺省同义——两种服务器拼写归一）；`""` = DEFAULT ''。
- 一次变更渲染为**一条 ALTER**：全部子句（改列/换名/加列/删列、键子句、表注释）合并进同一条语句，服务器对一条语句内的子句整体求值——要么完整生效要么整体拒绝；子句 tier 取并集的最坏值，data_loss 子句的风险计数挂在这一条语句上。无变更时语句为空。
- `structure.plan` 返回 `statements[]`（每条含 `kind`、`sql`、`tier`）、`worst_tier`、`confirm_hash`。`tier` 取值 ∈ instant（元数据级）/ rebuild（重建）/ data_loss（可能丢数据）；plan 是纯审查通道，只读元数据，不执行任何语句、不读表数据。
- `structure.apply` 附带与所审计划相同的草稿和 `confirm_hash`。只读连接直接拒绝，返回 `conn.read_only`，因为服务器侧开关不约束 DDL。服务端基于当前表状态重新 plan，哈希不一致时返回 `structure.drifted`，表示表在审查后已变动、需要重新生成计划。一致则按序执行，第一条失败即停，结果逐条上报为 `applied` / `failed` / `skipped`，失败条目带编码错误载荷 `reason`、`err_code`、`where`，其中 `where` 是语句位次。执行结果按数据返回，不按错误返回：DDL 隐式提交，已执行语句不可回滚。
- 错误码：`structure.plan_failed`（无法基于当前表状态生成计划：非基表、表不存在等）、`structure.plan_conflict`（草稿与当前表冲突，以 reason_code 区分，情形如下）、`structure.drifted`（见上）。
  - origin 列消失；
  - 改名重名；
  - 名称演化冲突；
  - 类型修饰词越族（UNSIGNED/ZEROFILL 仅限数值族，`modifier_invalid`）；
  - 自增列去键 `pk_auto_increment`；
  - 索引页签冲突见下。
- 生成列（`extra` 含 GENERATED）按普通列编辑：其表达式由服务端原样带入语句，执行前的计划审查就是把关。
- 索引页签：`indexes[]` 每行带有 `origin`（被编辑的现有索引名；空 = 新索引；改名 = `name` 与 `origin` 不同）、`name`、`kind`（缺省 = 带入现值；btree / hash / fulltext / spatial）、`unique`（缺省 = 带入现值；翻转即为定义变更）、`parts[]`、`invisible`（三态同列）、`comment`（缺省 = 不修改，出现即为生效值）。`parts[]` 有 `column`、`prefix`、`desc`、`expression` 四个字段；`prefix` 取 0 表示整列；表达式部分 `column` 为空。仅限二级索引：PRIMARY 归字段页签的键标记（草稿行认领 PRIMARY 会被拒绝）。整网格语义与字段页签相同：未被认领的现存二级索引渲染 DROP。
- 索引子句分类：仅改名 → `RENAME INDEX old TO new`；定义或装饰变更（kind / unique / parts / invisible / comment）→ `DROP INDEX` + `ADD [UNIQUE] INDEX name (parts) [USING HASH] [COMMENT] [INVISIBLE]` 一对；全部档位 instant。BTREE 是默认值，不拼写；HASH 仅 MEMORY/NDB 引擎接受新设置（其余引擎静默存为 BTREE，计划期拒绝 `index_kind_unsupported`）；FULLTEXT/SPATIAL 不可唯一（`index_kind_unique`）。键列拼写：`` `col` ``、`` `col`(N) ``、`` `col` DESC ``、`(expr)`；子句按名称排序发出（保证 confirm_hash 稳定）。
- 索引与列编辑联动：列改名穿过键列（未编辑的索引零子句——服务器自动重写）；删列收缩未被编辑索引的键列（投影后同形则零子句；收缩至空渲染显式 DROP）；显式编辑的键列引用了不存在的列会被拒绝（`index_column_missing`）。自增列防护扩展为「主键 ∪ 全部存活二级索引键列」的位置并集。
- 索引页签冲突 reason_code：`index_name_empty` / `index_name_exists` / `index_rename_collision` / `index_origin_missing` / `index_primary_reserved` / `index_parts_empty` / `index_column_missing` / `index_kind_invalid` / `index_kind_unique` / `index_kind_unsupported`。FK 依赖索引的删除由服务器裁决（错误 1553，由 apply 逐条上报承载）。
- 外键页签：`foreign_keys[]` 每行带有 `origin`（被编辑的现有约束名；空 = 新约束；改名 = `name` 与 `origin` 不同）、`name`、`columns[]`（本表列，按键序）、`ref_table`（同 schema 表名）、`ref_columns[]`、`on_update` / `on_delete`（三态：缺省 = 带入现值；restrict / cascade / set null / no action——SET DEFAULT 被拒绝，InnoDB 与 MariaDB 均不存储该值）。整网格语义与索引页签相同：未被认领的现存约束（含另一会话并发添加的）渲染 DROP；live 读取失败则整个 plan 失败（空集绝不读作「无外键」）。
- 外键子句分类：MySQL 没有 ALTER FOREIGN KEY，任何变更渲染为 `DROP FOREIGN KEY` + `ADD CONSTRAINT ... FOREIGN KEY (cols) REFERENCES tbl (cols) ON UPDATE ... ON DELETE ...` 一对（动作显式拼写，不依赖服务器默认）。子句落位体现语义：DROP FOREIGN KEY 先于列/索引的 DROP 子句，ADD FOREIGN KEY 排在最后（同一语句先删后建引用）。tier：ADD = rebuild（foreign_key_checks 默认开启 → COPY 整表复制）；DROP = instant。NO ACTION 与 RESTRICT 是同一行为的服务器双拼写——比较时合并（同义则零子句），显示与渲染忠实原文。
- 外键与列编辑联动：列改名穿过约束两侧的列清单（自引用两侧同一投影，未编辑的约束零子句）；删列撞上存活约束会被拒绝（`constraint_column_claimed`——删约束是用户自己的动作，不顺带渲染）；显式编辑的列名引用了不存在的列会被拒绝。
- 外键页签冲突 reason_code：`constraint_name_empty` / `constraint_name_exists`（schema 作用域查重）/ `constraint_origin_missing`（编辑目标已被并发删除）/ `constraint_column_missing` / `constraint_column_claimed` / `reference_invalid`（写法或跨 schema）/ `reference_table_missing` / `reference_column_missing` / `engine_unsupported`（非 InnoDB/NDB 引擎静默不存约束、分区表双向禁——数据库不给出约束的场合，plan 如实陈述）/ `action_invalid`（词表之外或 SET DEFAULT）。数据库可证会报错的场景（类型不匹配、SET NULL 打在 NOT NULL 列上、删除依赖索引报 1553）不预先拦截，执行期原文透传。

## 8. 连接生命周期（实现约定）

连接池由驱动层统一管理：按连接配置维护 `sql.DB` 池，空闲超时回收，连接配置变更时失效重建。服务层不直接持有数据库连接。

## 9. 缓存与版本

- 静态资源以内容哈希命名并长期缓存；`index.html` 不缓存。
- 客户端以 `system.ping` 返回的版本号检测前后端版本偏斜（浏览器用旧页面访问新服务的窗口期），并提示刷新。

## 10. 文件导出

`query.export`（`{ conn_id, schema, table, where?, order?, format, path, options?, query_id? }`）将当前筛选与排序下的全部匹配行流式写入本地文件，返回 `{ rows_written }`。

- `format` 取 `csv` 或 `json`；`path` 是前端保存对话框取得的绝对路径，服务端不做 UI。
- `options` 调节编码（全部可选，缺省 = 快捷路径的固定规则）：

| 字段 | 取值 | 缺省 | 适用 |
|---|---|---|---|
| `delimiter` | `,` `;` `\t` | `,` | CSV |
| `null_literal` | `\N` `NULL` `EMPTY`（空字段） | `\N` | CSV |
| `formula_guard` | 布尔 | `true` | CSV |
| `bom` | 布尔 | `true` | CSV |
| `header` | 布尔 | `true` | CSV |
| `indent` | 布尔（缩进展开，否则每行一条紧凑记录） | `false` | JSON |

- 分页与查询通道一致：有稳定排序时经游标 keyset 逐页拉取，排序键含 NULL 或无排序时回退 offset 窗口；内存占用恒为一页（1000 行）。
- 取消语义与 `query.exec` 相同：`query.cancel` 中止循环并删除未完成文件；任何失败同样清理后返回错误。
- BLOB 列按 NULL 导出（预览编码未定义，见 §3）。

### 导出编码

CSV 与 JSON 由两份实现（Go 写入器 / 前端编码器）共同遵守以下规则，双方各以防护测试强制：

- CSV 遵循 RFC 4180：含逗号 / 引号 / 换行的字段加引号、内部引号翻倍；分隔符 `,`；行尾 CRLF；文件以 UTF-8 BOM 开头；首行为列名。
- NULL 与空串可区分：CSV 中 NULL → 字面 `\N`、空串 → 空字段（MySQL `SELECT INTO OUTFILE` 惯例）；JSON 中 NULL → `null`、空串 → `""`。
- 公式注入防护（仅 CSV）：值以 `= + - @` 开头时前置 `'`，电子表格打开时不作为公式执行。
- JSON 为记录数组 `[{列名: 值}]`，每条记录一行、保持列序；值类型遵循 §3 单元格编码规则。
