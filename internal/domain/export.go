package domain

// ExportResult reports one completed file export.
type ExportResult struct {
	RowsWritten int64 `json:"rows_written"`
	// Path echoes the file actually written: a taken target gets a
	// sequence suffix instead of an overwrite, so the client's done
	// readout must show this, not the requested path.
	Path string `json:"path"`
	// Download carries the one-shot attachment URL of a server-side
	// temp export (the browser channel, empty request path).
	Download string `json:"download,omitempty"`
}

// ExportProgress reports how far one in-flight export has written.
type ExportProgress struct {
	RowsWritten int64 `json:"rows_written"`
	Running     bool  `json:"running"`
}

// ExportOptions tunes the encoding of one export (spec-api §8); zero
// values select the defaults of the quick path. NullLiteral is an enum
// ("\N", "NULL", "EMPTY") because the wire cannot carry an empty
// string as a choice.
type ExportOptions struct {
	Delimiter    string `json:"delimiter,omitempty"`
	NullLiteral  string `json:"null_literal,omitempty"`
	FormulaGuard *bool  `json:"formula_guard,omitempty"`
	Bom          *bool  `json:"bom,omitempty"`
	Header       *bool  `json:"header,omitempty"`
	// Encoding picks the CSV file's character set (spec-api §8): utf-8
	// (the default) or gbk. A GBK file never carries the BOM — it is a
	// UTF-8 marker — so the writer forces bom off.
	Encoding string `json:"encoding,omitempty"`
	// Indent switches json from NDJSON (one complete record per line)
	// to the indented record array.
	Indent bool `json:"indent,omitempty"`
	// EscapeNonAscii switches json output to all-ASCII: every rune
	// past ASCII becomes its \uXXXX escape.
	EscapeNonAscii bool `json:"escape_non_ascii,omitempty"`
	// CellType picks the xlsx cell typing (spec-api §8): numeric (the
	// default) writes plain integers and float/double as number cells;
	// text writes every value as literal text.
	CellType string `json:"cell_type,omitempty"`
	// InsertVerb picks the sql INSERT semantics (spec-api §8): insert
	// (the default) fails on a duplicate key, insert_ignore skips the
	// conflicting row, replace deletes the old row first.
	InsertVerb string `json:"insert_verb,omitempty"`
	// BatchRows is the sql statement batch: rows per INSERT statement,
	// 0 = the writer default.
	BatchRows int `json:"batch_rows,omitempty"`
	// Ddl opens the sql file with the table's CREATE statement.
	Ddl bool `json:"ddl,omitempty"`
	// Overwrite is the write-target clause, not an encoding: true only
	// when the caller already confirmed an overwrite (the native save
	// dialog's replace prompt). Any other caller omits it, and a taken
	// target is numbered — never overwritten.
	Overwrite bool `json:"overwrite,omitempty"`
}
