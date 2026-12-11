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
- HTTP 状态语义：`200 + ok:false` 表示业务错误；`4xx/5xx` 只表示传输层错误（解析失败、服务不可达等）。两类语义不混用。
- 桌面通道的错误经过结构化序列化传递，结构与上面一致。
- 错误码段位：

| 段 | 归属 |
|---|---|
| `conn.*` | 连接配置 |
| `driver.*` | 数据库驱动（拨号、方言、元数据） |
| `query.*` | 查询执行 |
| `relation.*` | 关联编排 |
| `structure.*` | 表结构变更 |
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

- 响应采用列式紧凑编码：`columns` 是列元数据，`rows` 是二维数组。单元格是 JSON 标量，`null` 表示 SQL NULL。
- `total` 是近似计数，可能缺省（代价敏感的场景跳过 COUNT）。
- 末页模式：请求的 `page.mode` 为 `"last"` 时，服务端先执行 COUNT 求总行数，再按 `ceil(total / limit)` 计算末页 offset 取回该页，`total` 随页返回。行为约束：与 `cursor` 互斥（违反返回 bad params）；`include_total` 无需同时携带（语义已含）；`Result.page` 回显服务端实际取用的 offset/limit，调用方以此校正页码。COUNT 失败即短路，不执行取数。
- 深翻页使用游标通道。请求附带 `cursor: { columns, values }`（上一页最后一行在排序键上的取值）时，服务端在 WHERE 中追加行构造器谓词，并忽略 `offset`，页深不影响查询成本。使用条件：`order` 非空、游标列与排序前缀一致、游标值不含 `null`、不与 `include_total` 组合；违反条件返回 bad params。不存在稳定排序键时回退 `offset` 窗口。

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

字符串化的数值列显示时无需转换；排序、聚合等数值运算由前端按需解析。

## 4. 自由语句通道

`query.exec_sql`（`{ conn_id, sql, schema?, row_cap?, query_id? }`）执行单条语句，返回与 `query.exec` 相同的 `Result` 结构。`schema` 是语句的会话当前库，未限定名称的表在该库中解析；`row_cap` 覆盖默认行数上界。

- 只接受单条语句，堆叠多条语句报错。
- 写语句不由客户端拦截，防线是服务器账号权限与连接的只读开关。
- 连接可选只读（`ConnConfig.ReadOnly`）：只读连接上服务器拒绝 DML；DDL 不受该开关约束。
- 结果行数上界为 1000；超出时读取提前停止并置 `truncated: true`。语句保持原样，不注入 LIMIT。

## 5. 查询取消

- 请求可以附带客户端生成的 `query_id`。`query_id` 在服务端独占：同一 id 在执行期间再次注册会被拒绝，返回 `query.id_conflict`。
- `query.cancel({query_id})` 取消在途请求；被取消的调用返回 `query.cancelled`。取消由服务端执行，中止正在执行的语句。
- `query.apply_changes` 附带 `query_id` 时同样可被取消：进行中的事务整体回滚，不会部分提交。
- `structure.apply` 附带 `query_id` 时同样可被取消。取消只中断尚未执行的语句；已执行语句随 DDL 隐式提交生效，已生效部分以服务器当前状态为准。
- 读通道（`query.exec` / `query.exec_sql` / `query.export`）持有租约：客户端通过 `query.renew({query_ids})` 周期性续期；距上次续期超过超时窗口后，服务端回收该查询并返回 `query.cancelled`。写通道与未续期的调用方没有租约，不在回收范围内。
- 桌面与浏览器两个通道行为一致，不依赖传输层的隐式断连感知。

## 6. 服务清单（v1）

| 服务 | 方法 | 说明 |
|---|---|---|
| system | ping / memory / documents_dir | 活性与版本；进程内存读数；本机默认文件存放目录（文档目录，缺失回退主目录；无可用目录时返回空） |
| connection | list / save / delete / test / test_config | 连接配置管理（save 为 upsert：空 ID 创建、有 ID 更新）；test 与 test_config 分别测试已保存与未保存的配置 |
| metadata | schemas / tables / columns / foreign_keys / table_info | 库、表、列与外键元数据；table_info 返回单表存储统计、索引清单与外键约束聚合（含列清单、被引用的表与列、两个动作，均用数据库原词） |
| query | exec / exec_sql / apply_changes / cancel / renew / export | 结构化查询、自由语句执行、编辑缓冲单事务提交、取消、读查询租约续期、全量结果流式导出 |
| relation | lookup / list / save / delete / layout | 关联编排与手工关系；layout 读写 ER 画布布局（带 `positions` 为写，不带为读） |
| structure | read / plan / apply | 表结构变更：读取结构快照；从快照与草稿生成语句计划（分级），确认哈希校验通过后按序执行 |

## 7. 表结构变更（structure）

输入是结构化草稿，不是 SQL，客户端不拼接 DDL。`structure.read` 返回表全量结构**快照**（`schema` / `table`、表级选项、主键成员序、列、索引、外键、检查、触发器；不含 auto_increment 计数器）。`structure.plan` 与 `structure.apply` 携带快照与草稿：语句基于快照渲染，快照同时是这两个调用的目标表标识。`structure.plan` 不执行语句。表不存在与非基表由 `structure.read` 拒绝（`structure.plan_failed`）。

### 公共约定（四个页签共用）

- **origin**：草稿行的 `origin` 是被编辑的现有行名。空 = 新增行；`name` 与 `origin` 不同 = 改名，`name` 是终名。
- **基准**：本节所有「现值 / 当前」均指客户端快照所载的状态；「带入现值」即带入快照值。
- **三态字段**：缺省（字段不出现）= 带入现值；出现 = 生效值。
- **整网格语义**：`indexes[]` / `foreign_keys[]` / `checks[]` / `triggers[]` 出现时是目标全集，未被认领的快照行渲染 DROP。`columns[]` 必填且恒为全集：快照中未列出的列渲染 `DROP COLUMN`，不存在「缺席 = 不动」的形态。
- **确定性**：同一（快照，草稿）渲染出同一组语句与同一 `confirm_hash`。

### 字段页签

`columns[]` 每行的字段：

| 字段 | 含义 |
|---|---|
| `origin` / `name` | 按公共约定 |
| `type` | 类型全文 |
| `nullable` | 布尔；与 `primary` 同为真时按 NOT NULL 渲染 |
| `default` | 三态：缺省 = 无子句；`"NULL"` = DEFAULT NULL（可空列上与缺省同义）；`""` = DEFAULT '' |
| `comment` | 列注释 |
| `primary` | true = 属于草稿主键 |
| `auto_increment` | `on` / `off`；仅整型族，其余服务端拒绝 |
| `on_update` | `""` = 不变；否则 ON UPDATE 表达式原文；仅接受 `CURRENT_TIMESTAMP[(n)]`，其余拒绝（`value_invalid`） |
| `charset` / `collation` | 均空 = 带入现值（非字符类型为空）；collation 随 charset；两值须为纯词（字母 / 数字 / 下划线，`value_invalid`） |
| `invisible` | `on` / `off` |

主键：目标键的成员次序由草稿级字段 `primary_columns`（成员终名清单）承载——清单恰好覆盖全部 `primary` 标记行时按清单次序渲染；缺失、含未标记名或部分覆盖时回退为标记行的草稿次序。目标键与现值键的成员及次序一致则不渲染键子句（改名随列带入）；不一致则渲染 `DROP PRIMARY KEY` 与/或 `ADD PRIMARY KEY (成员…)`。键列删除时随列离开目标定义。主键列按服务器规则强制 NOT NULL。自增列必须保有键位置（`pk_auto_increment`；该防护覆盖主键与全部现值二级索引的键列）。

生成列（`extra` 含 GENERATED）按普通列编辑，表达式由服务端原样带入语句。

### 语句与执行

一次变更渲染为一条 ALTER 语句，列与键子句、表级选项全部合并。`structure.plan` 返回 `statements[]`（每条含 `kind`、`sql`、`tier`）、`worst_tier`、`confirm_hash`。`tier` ∈ instant（元数据级）/ rebuild（重建）/ data_loss（可能丢数据），取各子句的最坏值。

`structure.apply` 附带与所审计划相同的快照、草稿和 `confirm_hash`。只读连接直接拒绝（`conn.read_only`，因为只读开关不约束 DDL）。服务端以同一快照重新 plan，哈希不一致返回 `structure.drifted`。一致则按序执行，第一条失败即停；结果逐条上报为 `applied` / `failed` / `skipped`，失败条目带 `reason`、`err_code`、`where`（语句位次）。执行结果按数据返回，不按错误返回：DDL 隐式提交，已执行语句不可回滚。

错误码：`structure.plan_failed`（无法基于快照生成计划；`structure.read` 对表不存在与非基表返回同一码）、`structure.plan_conflict`（草稿与快照冲突，reason_code 见下）、`structure.drifted`（见上）。

字段页签冲突 reason_code：

| reason_code | 情形 |
|---|---|
| `origin_missing` | origin 列消失 |
| `rename_collision` | 改名重名 |
| `origin_duplicate` | 名称演化冲突 |
| `modifier_invalid` | UNSIGNED / ZEROFILL 仅限数值族 |
| `pk_auto_increment` | 自增列失去键位置 |
| `value_invalid` | charset / collation 非纯词；on_update 不在 CURRENT_TIMESTAMP 白名单 |

### 索引页签

`indexes[]` 每行的字段（仅二级索引；PRIMARY 归字段页签的键标记，草稿行认领 PRIMARY 会被拒绝）：

| 字段 | 含义 |
|---|---|
| `origin` / `name` | 按公共约定 |
| `kind` | 三态：btree / hash / fulltext / spatial |
| `unique` | 三态布尔；翻转即定义变更 |
| `parts[]` | 键部清单 |
| `invisible` | 三态 |
| `comment` | 缺省 = 不修改；出现 = 生效值（空串清空） |

`parts[]` 的字段：`column`（列名）、`prefix`（前缀长度，0 = 整列）、`desc`（降序）、`expression`（表达式原文，此时 `column` 为空；括号不配平或含注释符 `--` / `#` / `/*` 时拒绝，`value_invalid`）。

任何变更渲染为 `DROP INDEX` + `ADD [UNIQUE] INDEX` 一对（仅改名时为 `RENAME INDEX old TO new`）。

与列编辑联动：列改名穿过键列，未编辑的索引零子句；删列收缩未编辑索引的键部，投影后同形则零子句，收缩至空渲染显式 DROP；显式编辑引用不存在的列会被拒绝（`index_column_missing`）。

索引页签冲突 reason_code：

| reason_code | 情形 |
|---|---|
| `index_name_empty` | 名称为空 |
| `index_name_exists` | 名称已存在 |
| `index_rename_collision` | 改名撞现存名 |
| `index_origin_missing` | origin 索引已消失 |
| `index_primary_reserved` | 认领保留名 PRIMARY |
| `index_parts_empty` | 键部清单为空 |
| `index_column_missing` | 键列不存在 |
| `index_kind_invalid` | kind 不在词表 |
| `index_kind_unique` | FULLTEXT / SPATIAL 不可唯一 |
| `index_kind_unsupported` | 当前引擎不接受该 kind |
| `value_invalid` | 表达式键部括号不配平或含注释符 |

FK 依赖索引的删除由服务器裁决（错误 1553，由 apply 逐条上报承载）。

### 外键页签

`foreign_keys[]` 每行的字段：

| 字段 | 含义 |
|---|---|
| `origin` / `name` | 按公共约定 |
| `columns[]` | 本表列，按键序 |
| `ref_table` | 同 schema 表名 |
| `ref_columns[]` | 被引用列，按键序 |
| `on_update` / `on_delete` | 三态：restrict / cascade / set null / no action；SET DEFAULT 被拒绝（`action_invalid`） |

MySQL 没有 ALTER FOREIGN KEY：任何变更渲染为 `DROP FOREIGN KEY` + `ADD CONSTRAINT … FOREIGN KEY …` 一对，动作显式拼写。NO ACTION 与 RESTRICT 视为同义，改动在这对同义词之间不产生子句；显示与渲染忠实原文。

与列编辑联动：列改名穿过约束两侧的列清单，未编辑的约束零子句；删列撞上现值约束会被拒绝（`constraint_column_claimed`，删约束是用户自己的动作，不顺带渲染）；显式编辑引用不存在的列会被拒绝（`constraint_column_missing`）。

外键页签冲突 reason_code：

| reason_code | 情形 |
|---|---|
| `constraint_name_empty` | 名称为空 |
| `constraint_name_exists` | schema 作用域查重 |
| `constraint_origin_missing` | origin 约束已消失（并发修改） |
| `constraint_column_missing` | 列名不存在 |
| `constraint_column_claimed` | 删列撞上现值约束 |
| `reference_invalid` | 引用写法无效或跨 schema |
| `reference_table_missing` | 被引用表不存在 |
| `reference_column_missing` | 被引用列不存在 |
| `engine_unsupported` | 非 InnoDB / NDB 引擎不存储约束、分区表禁用；数据库不给出约束时 plan 如实陈述 |
| `action_invalid` | 动作词表之外或 SET DEFAULT |

数据库可证会报错的场景（类型不匹配、SET NULL 打在 NOT NULL 列上、删除依赖索引报 1553）不预先拦截，执行期原文透传。

### 检查页签

`checks[]` 每行的字段：

| 字段 | 含义 |
|---|---|
| `origin` / `name` | 按公共约定 |
| `expression` | 条件原文（裸条件，渲染时加括号） |
| `enforced` | 三态布尔；false 渲染 NOT ENFORCED，新增行缺省 = ENFORCED |

MySQL 没有改名或原位改写：除强制翻转外任何变更渲染为 `DROP CHECK` + `ADD CONSTRAINT … CHECK (…) [NOT ENFORCED]` 一对，同名一对合法。仅强制翻转（名与条件均未变）渲染窄形式 `ALTER CHECK … {ENFORCED \| NOT ENFORCED}`。`ADD CHECK` 校验存量数据但不重建表，`tier` 为 instant。

与列编辑联动：条件是不透明文本，列改名不穿过表达式；删列撞上现值检查由服务器裁决，原文透传。

检查页签冲突 reason_code：

| reason_code | 情形 |
|---|---|
| `check_name_empty` | 名称为空 |
| `check_name_exists` | schema 作用域查重（草稿内重名同码）；被本计划释放的名字不拒——整网格删除或改名让位后，同名 ADD 合法 |
| `check_origin_missing` | origin 检查已消失（并发修改） |
| `check_expression_empty` | 条件为空 |
| `value_invalid` | 条件括号不配平或含注释符（`--` / `#` / `/*`） |

数据库可证会报错的场景（条件引用不存在的列、强制校验撞存量数据报 3819）不预先拦截，执行期原文透传；括号不配平或含注释符在计划期拒绝（`value_invalid`）。`information_schema.check_constraints` 不存在的服务器（MySQL 8.0.16 之前 / MariaDB）读取按原样报错，结构编辑随之不可用：不做版本探测是既定行为。

### 触发器页签

`triggers[]` 每行的字段：

| 字段 | 含义 |
|---|---|
| `origin` / `name` | 按公共约定 |
| `timing` | BEFORE / AFTER；渲染规范大写词，草稿拼写不影响 |
| `event` | INSERT / UPDATE / DELETE；同上 |
| `body` | 主体原文，渲染原样带入，不做转义 |

MySQL 没有 ALTER / RENAME TRIGGER：任何变更渲染为独立的 `DROP TRIGGER \`db\`.\`name\`` 与 `CREATE TRIGGER \`db\`.\`name\` {BEFORE\|AFTER} {INSERT\|UPDATE\|DELETE} ON \`db\`.\`table\` FOR EACH ROW <body>` 一对，不进 ALTER，`tier` 为 instant。触发器语句排在 ALTER 语句之后，先全部 DROP 再 CREATE，同名一对合法。重建的触发器的 CREATE 携带 `FOR EACH ROW PRECEDES \`<同组内最近一个本计划之后仍在的触发器>\``，保持其原有执行位，引用用终名；离组的行（timing / event 被编辑）与新增行不带子句，无仍存在的后继时无子句。重建的副作用如实发生：definer 变为执行连接的用户，`sql_mode` / 字符集 / 创建时间随重建会话刷新。

与列编辑联动：body 是不透明文本，列改名不穿过 body；未编辑的触发器零语句；删列撞上触发器引用由服务器裁决，原文透传。

触发器页签冲突 reason_code：

| reason_code | 情形 |
|---|---|
| `trigger_name_empty` | 名称为空 |
| `trigger_name_exists` | schema 作用域查重（草稿内重名同码）；被本计划释放的名字不拒——整网格删除或改名让位后，同名 CREATE 合法 |
| `trigger_origin_missing` | origin 触发器已消失（并发修改） |
| `trigger_body_empty` | 主体为空 |
| `trigger_timing_invalid` | timing 不在词表 |
| `trigger_event_invalid` | event 不在词表 |

数据库可证会报错的场景（body 语法、body 引用不存在的列、TRIGGER 权限缺失）不预先拦截，执行期原文透传。`information_schema.triggers` 读取失败按原样报错，结构编辑随之不可用：不做版本探测是既定行为。

### 表选项页签

表级属性是单记录，不走 origin / 整网格语义；`table_comment` 与下列五个字段同为三态指针：缺省 = 带入现值，出现 = 生效值。

| 字段 | 含义 |
|---|---|
| `table_comment` | 表注释；空串清除 |
| `engine` | 存储引擎名 |
| `charset` | 表默认字符集 |
| `collation` | 表默认排序规则 |
| `row_format` | 行格式；渲染大写规范词 |
| `auto_increment` | 自增计数器下一个值，字符串承载（BIGINT UNSIGNED 超 JSON 数精度） |

出现且与快照值相等的字段不渲染子句（engine / row_format / charset / collation 比对不区分大小写）；空串视同缺省（选项没有可清除的空态）。`auto_increment` 不在快照内，出现即渲染子句。四个词字段（engine / charset / collation / row_format）须为纯词（仅字母、数字、下划线），否则拒绝——子句串以逗号分隔，别的内容可能夹带第二条子句。渲染并入唯一一条 ALTER：表选项子句位于列与键子句之后、检查的 ALTER / ADD 子句之前（检查的 DROP 子句按既定语序位于语句头部），组内固定次序 `ENGINE → AUTO_INCREMENT → DEFAULT CHARSET → COLLATE → ROW_FORMAT → COMMENT`。

`tier`：`engine` 或 `row_format` 任一渲染即 rebuild（重建表）；计数器、表默认字符集/排序规则、表注释为 instant。仅表级选项渲染时语句 kind 为 modify。

字符集语义：只写 `charset` 不写 `collation` 时，服务端落新字符集的默认排序规则；只写 `collation` 时字符集由排序规则隐含——两种单侧形态都不可能错配。`charset` 只改**表默认**（影响此后新增列的默认与表默认排序规则），不改存量列与数据；`CONVERT TO CHARACTER SET`（重写存量数据）不在本通道提供。

配对校验：`DEFAULT CHARSET` 与 `COLLATE` 两个子句**同时渲染**时校验该显式对，不属于同一字符集即拒绝（`table_collation_mismatch`）——这正是 MySQL 执行期报 1253 的唯一形态。

表选项冲突 reason_code：

| reason_code | 情形 |
|---|---|
| `table_auto_increment_invalid` | 自增计数器非正整数，或超出 BIGINT UNSIGNED 表示范围 |
| `table_collation_mismatch` | 同时渲染的排序规则不属于配对的字符集 |
| `table_option_word_invalid` | 词字段不是纯词（字母 / 数字 / 下划线） |

引擎不存在、行格式词不被当前引擎接受等由数据库裁决的场景不预先拦截，执行期原文透传。`information_schema.tables` 与排序规则目录读取失败按原样报错。

## 8. 文件导出

`query.export`（`{ conn_id, schema, table, where?, order?, format, path?, filename?,
options?, query_id? }`）将当前筛选与排序下的全部匹配行流式写入本地文件，返回
`{ rows_written, path, download? }`。

- `format` 取 `csv`、`json`、`xlsx` 或 `sql`。
- `path` 是绝对路径（桌面通道）；留空为浏览器通道——服务端写自己的临时文件，结果
  带一次性附件地址 `download`，`filename` 是附件名。该地址只能取一次，取完即删；
  未被领取的临时文件在 1 小时后随注册表清扫。
- `path` 回显实际写出的文件：目标已存在且未允许覆盖时，自动加序号（`base-1.ext`、
  `-2`…，上限 100 次后报错）；完成态显示以回显为准。
- `options` 调节编码（全部可选，缺省 = 快捷路径的固定规则）：

| 字段 | 取值 | 缺省 | 适用 |
|---|---|---|---|
| `delimiter` | `,` `;` `\t` | `,` | CSV |
| `null_literal` | `\N` `NULL` `EMPTY`（空字段） | `\N` | CSV |
| `formula_guard` | 布尔 | `true` | CSV |
| `bom` | 布尔 | `true` | CSV |
| `header` | 布尔 | `true` | CSV |
| `encoding` | `utf-8` `gbk` | `utf-8` | CSV |
| `indent` | 布尔（缩进展开为记录数组，否则 NDJSON） | `false` | JSON |
| `escape_non_ascii` | 布尔（非 ASCII 一律 `\uXXXX`，全 ASCII 输出） | `false` | JSON |
| `cell_type` | `numeric` `text` | `numeric` | xlsx |
| `insert_verb` | `insert` `insert_ignore` `replace` | `insert` | SQL |
| `batch_rows` | 1–1000（每条 INSERT 的行数） | 100 | SQL |
| `ddl` | 布尔（文件以该表的 CREATE 语句开头） | `false` | SQL |
| `overwrite` | 布尔 | `false` | 写目标：`true` 仅当调用方已确认覆盖（原生保存对话框的「替换」），服务端就地写；缺省时撞名加序号、绝不覆盖 |

- 分页按排序键分两级：导出在排序上追加主键决胜列（与首项同向）构成唯一键，且该键
  全部 NOT NULL 时按键集游标分批拉取；无法构成（表无主键）、无排序、或键中任一列
  可空时，单条语句流式读完——单语句单快照，并发写不重不漏，没有 offset 回退。
- 进度查询独立于租约续期：`query.export_progress`（`{ query_id }` →
  `{ rows_written, running }`）。未知或已结束的 id 返回 `{0, false}`（no-op）；在飞
  id 的 `running` 为真，`rows_written` 为已写行数；一旦 `running` 为假，行数以
  `query.export` 的返回值为准（导出返回后读数为 `{0, false}`）。
- 取消语义与 `query.exec` 相同：`query.cancel` 中止循环并删除未完成文件；失败同样
  清理后返回错误。
- BLOB 列写长度占位符 `(binary xx B)`。

### 导出编码

CSV 与 JSON 由 Go 写入器与前端编码器两份实现共同遵守以下规则，双方各以防护测试强制；
xlsx 与 sql 由 Go 写出器单独实现：

- CSV 遵循 RFC 4180：含逗号 / 引号 / 换行的字段加引号、内部引号翻倍；分隔符 `,`；行尾 CRLF；文件以 UTF-8 BOM 开头；首行为列名。
- CSV 编码轴（缺省 UTF-8）另选 GBK：GBK 文件强制无 BOM（BOM 是 UTF-8 标记）；
  目标字符集写不出的字符使导出失败并清理，不写替换字节。
- NULL 与空串可区分：CSV 中 NULL → 字面 `\N`、空串 → 空字段（MySQL `SELECT INTO OUTFILE` 惯例）；JSON 中 NULL → `null`、空串 → `""`。
- 公式注入防护（仅 CSV）：值以 `= + - @` 开头时前置 `'`，电子表格打开时不作为公式执行。
- JSON 的 compact 形态为 NDJSON：每行一条完整记录对象，无包裹、无逗号；
  indented 形态为记录数组；两者保持列序；值类型遵循 §3 单元格编码规则。
- xlsx 为单工作表工作簿：工作表名取表名清洗结果（工作表非法字符剔除、超 31 字符截断、清洗后为空回退默认名）；首行为列名，无表头开关。
- xlsx 文本一律字面量存储（内联字符串），`=` 开头的值不作为公式执行，无需公式防护。
- xlsx 的 NULL 与空串同为空单元格，区别不保留；BLOB 列写长度占位符 `(binary xx B)`。
- xlsx 单元格类型（`cell_type`，缺省 `numeric`）：`numeric` 下 TINYINT–INT（含
  UNSIGNED 变体）/ YEAR 写整数单元格、FLOAT / DOUBLE 写浮点单元格；BIGINT /
  UNSIGNED BIGINT 与 DECIMAL 保持字符串——xlsx 数字单元格是 IEEE 双精度，超过
  2^53 的整数与十进制小数会丢精度；`text` 下所有值均为文本单元格。
- sql 文件为批行数合并的多行 INSERT（每语句一批），语句带列名清单、相互独立；
  文件头是表名注释；`ddl` 开时以 `SHOW CREATE TABLE` 的建表语句开头。
- sql 值一律写字符串字面量（MySQL 导入时按列类型自动转换，往返无损）；SQL NULL
  写裸关键字 `NULL`；BLOB 列写长度占位符 `'(binary xx B)'`；转义覆盖反斜杠、
  单引号、NUL、换行、回车、制表符与 Ctrl+Z。
- sql 写入语句语义（`insert_verb`）：`insert` 撞主键报错（缺省）、`insert_ignore`
  跳过冲突行、`replace` 先删旧行。
