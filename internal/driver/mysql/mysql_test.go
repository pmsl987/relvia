package mysql

import (
	"testing"

	"github.com/go-sql-driver/mysql"

	"github.com/ykan821/kingfisher/internal/domain"
)

// One call = one statement is the execution model the raw WHERE
// channel relies on; a user param must not switch the driver into
// batch mode behind it. The DSN is parsed back because that is the
// exact path the driver takes — string matching would not prove the
// override chain.
func TestBuildDSNPinsMultiStatementsOff(t *testing.T) {
	config := domain.ConnConfig{
		Name:     "t",
		Driver:   "mysql",
		Host:     "h",
		Port:     3306,
		User:     "u",
		Database: "d",
		Params: map[string]string{
			"multiStatements": "true",
			"sql_mode":        "STRICT_ALL_TABLES",
		},
	}
	dsn, err := buildDSN(config)
	if err != nil {
		t.Fatalf("buildDSN: %v", err)
	}
	parsed, err := mysql.ParseDSN(dsn)
	if err != nil {
		t.Fatalf("parse DSN: %v", err)
	}
	if parsed.MultiStatements {
		t.Fatalf("multiStatements survived the pin: %s", dsn)
	}
	// The pin is surgical: session variables still reach the server.
	if parsed.Params["sql_mode"] != "STRICT_ALL_TABLES" {
		t.Fatalf("session variable dropped: %s", dsn)
	}
}
