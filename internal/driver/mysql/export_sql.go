package mysql

import (
	"bufio"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"strings"

	"github.com/ykan821/kingfisher/internal/domain"
)

// The sql writer (spec-api §8 导出编码): a header comment naming the
// table, an optional DDL statement, then batched multi-row INSERTs —
// one statement per batch_rows rows. Every value is a quoted string
// literal; MySQL converts the text back to the column's type on
// import, so the round trip is lossless. NULL is the bare NULL keyword
// and binary columns are the shared length placeholder as a string.
const sqlBatchRowsDefault = 100

// sqlSink streams the file body through a buffered writer: the
// statement prefix goes out at the batch's first row, the `;` at its
// last, so memory stays at one row regardless of batch_rows.
type sqlSink struct {
	writer      *bufio.Writer
	rules       exportRules
	schema      string
	table       string
	verb        string
	columnRefs  string
	columnTypes []string
	// beginDDL writes the DDL section when the rules ask for it; nil
	// when the rules don't. The loop owns the connection, so the DDL
	// arrives here as a ready callback instead of the sink querying
	// itself.
	beginDDL func() (string, error)
	// statementOpen marks a batch mid-flight: rows are appending to a
	// statement whose `;` has not been written.
	statementOpen bool
	rowsInBatch   int
}

func newSqlSink(file *os.File, rules exportRules, schema, table string, beginDDL func() (string, error)) *sqlSink {
	sink := &sqlSink{
		writer: bufio.NewWriterSize(file, 64*1024),
		rules:  rules,
		schema: schema,
		table:  table,
	}
	if rules.ddl {
		sink.beginDDL = beginDDL
	}
	return sink
}

// begin opens the body: the header comment, the USE anchor (the
// statements and the DDL are unqualified, so the file imports into its
// own schema regardless of the importing session's default), then the
// DDL statement when the rules ask for it. The verb and the column
// references are the same for every statement — computed once here.
func (sink *sqlSink) begin(columns, columnTypes []string) error {
	sink.columnTypes = columnTypes
	sink.verb = "INSERT"
	switch sink.rules.insertVerb {
	case "insert_ignore":
		sink.verb = "INSERT IGNORE"
	case "replace":
		sink.verb = "REPLACE"
	}
	quoted := make([]string, len(columns))
	for index, column := range columns {
		quoted[index] = quoteIdent(column)
	}
	sink.columnRefs = strings.Join(quoted, ", ")
	if _, err := fmt.Fprintf(sink.writer,
		"-- Kingfisher export of %s.%s (%d rows per statement)\n\nUSE %s;\n\n",
		sink.schema, sink.table, sink.rules.batchRows, quoteIdent(sink.schema)); err != nil {
		return err
	}
	if sink.beginDDL != nil {
		ddl, err := sink.beginDDL()
		if err != nil {
			return err
		}
		if _, err := sink.writer.WriteString(ddl); err != nil {
			return err
		}
	}
	return nil
}

// row streams one row into the current statement: the prefix opens it
// at the first row, a comma joins the rest, and a full batch closes
// the statement.
func (sink *sqlSink) row(rawValues []sql.RawBytes) error {
	if !sink.statementOpen {
		if _, err := fmt.Fprintf(sink.writer, "%s INTO %s (%s) VALUES\n",
			sink.verb, quoteIdent(sink.table), sink.columnRefs); err != nil {
			return err
		}
		sink.statementOpen = true
		sink.rowsInBatch = 0
	} else if _, err := sink.writer.WriteString(",\n"); err != nil {
		return err
	}
	cells := make([]string, len(rawValues))
	for index, raw := range rawValues {
		cells[index] = sqlCell(raw, sink.columnTypes[index])
	}
	if _, err := sink.writer.WriteString("(" + strings.Join(cells, ", ") + ")"); err != nil {
		return err
	}
	sink.rowsInBatch++
	if sink.rowsInBatch >= sink.rules.batchRows {
		return sink.closeStatement()
	}
	return nil
}

// closeStatement terminates the in-flight statement; a closed one (or
// an empty run) passes through.
func (sink *sqlSink) closeStatement() error {
	if !sink.statementOpen {
		return nil
	}
	if _, err := sink.writer.WriteString(";\n"); err != nil {
		return err
	}
	sink.statementOpen = false
	sink.rowsInBatch = 0
	return nil
}

func (sink *sqlSink) finish() error {
	if err := sink.closeStatement(); err != nil {
		return err
	}
	return sink.writer.Flush()
}

func (sink *sqlSink) discard() {}

// ddlSource resolves the table's CREATE statement on the export
// connection. The result rides to the sink as a callback so the sink
// never touches the connection itself; the callback defers the error
// — a DDL read failing fails the export at begin, before any row
// lands.
func (conn *Conn) ddlSource(ctx context.Context, schema, table string) func() (string, error) {
	return func() (string, error) {
		return showCreateTable(ctx, conn.db, schema, table)
	}
}

// showCreateTable reads the table's CREATE statement verbatim. The
// result row's second column is the statement (the first names the
// table; MariaDB appends a third); reading it by position keeps one
// spelling across all of them, and the statement ends with its own
// terminator.
func showCreateTable(ctx context.Context, db *sql.DB, schema, table string) (string, error) {
	rows, err := db.QueryContext(ctx,
		fmt.Sprintf("SHOW CREATE TABLE %s.%s", quoteIdent(schema), quoteIdent(table)))
	if err != nil {
		err = mapKilled(err)
		if errors.Is(err, context.Canceled) {
			return "", err // see the query funnel: cancellation stays itself
		}
		return "", domain.NewError(domain.ErrCodeDriverQuery, nil, err.Error())
	}
	defer rows.Close()
	if !rows.Next() {
		err = rows.Err()
		if err == nil {
			err = domain.NewError(domain.ErrCodeDriverQuery,
				map[string]any{"reason": "the table's CREATE statement did not come back"}, "")
		}
		return "", err
	}
	columns, err := rows.Columns()
	if err != nil {
		return "", domain.NewError(domain.ErrCodeDriverQuery, nil, err.Error())
	}
	scan := make([]sql.RawBytes, len(columns))
	args := make([]any, len(columns))
	for index := range scan {
		args[index] = &scan[index]
	}
	if err := rows.Scan(args...); err != nil {
		return "", domain.NewError(domain.ErrCodeDriverQuery, nil, err.Error())
	}
	if len(scan) < 2 || scan[1] == nil {
		return "", domain.NewError(domain.ErrCodeDriverQuery,
			map[string]any{"reason": "the CREATE statement column is missing"}, "")
	}
	return string(scan[1]) + ";\n", nil
}

// sqlCell renders one database cell as SQL literal text: NULL is the
// bare keyword, binary columns the shared length placeholder (spec-api
// §8) — raw bytes would mojibake through the text escaping — and
// everything else a quoted string.
func sqlCell(raw sql.RawBytes, databaseType string) string {
	if raw == nil {
		return "NULL"
	}
	switch databaseType {
	case "BINARY", "VARBINARY", "BLOB", "TINYBLOB", "MEDIUMBLOB", "LONGBLOB", "BIT":
		return fmt.Sprintf("'(binary %d B)'", len(raw))
	}
	return "'" + sqlEscapeText(string(raw)) + "'"
}

// sqlEscapeText applies the MySQL string-literal escaping: a backslash
// or quote character gets its backslash escape, and the high control
// characters (NUL and the line break family) get the short escapes —
// MySQL string literals may not carry them raw.
func sqlEscapeText(text string) string {
	var builder strings.Builder
	for _, char := range text {
		switch char {
		case 0:
			builder.WriteString(`\0`)
		case '\n':
			builder.WriteString(`\n`)
		case '\r':
			builder.WriteString(`\r`)
		case '\t':
			builder.WriteString(`\t`)
		case '\x1a': // Ctrl+Z, the Windows EOF marker
			builder.WriteString(`\Z`)
		case '\\':
			builder.WriteString(`\\`)
		case '\'':
			builder.WriteString(`\'`)
		default:
			builder.WriteRune(char)
		}
	}
	return builder.String()
}
