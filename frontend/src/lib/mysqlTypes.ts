/**
 * MySQL type vocabulary for the structure editor's Type combobox:
 * plain types and parameterized templates ordered by commonness. The
 * list suggests — free text stays, the server's plan is the only
 * validator. Dialect knowledge lives here beside mysqlDateKind, not
 * in the grid.
 */
export const MYSQL_TYPE_OPTIONS: readonly string[] = [
  'int',
  'bigint',
  'tinyint(1)',
  'varchar(191)',
  'varchar(50)',
  'varchar(255)',
  'char(36)',
  'text',
  'longtext',
  'decimal(10,2)',
  'double',
  'float',
  'date',
  'datetime',
  'timestamp',
  'time',
  'year',
  'json',
  'blob',
  "enum('a','b')",
]
