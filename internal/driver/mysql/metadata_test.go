package mysql

import (
	"errors"
	"net"
	"testing"

	"github.com/ykan821/kingfisher/internal/domain"
)

func TestWrapQueryErrorClassifiesDialFailures(t *testing.T) {
	conn := &Conn{host: "10.255.255.1", port: 3306}

	cases := []struct {
		name string
		err  error
		code string
	}{
		{
			"a dial failure keeps the endpoint",
			&net.OpError{Op: "dial", Net: "tcp",
				Err: errors.New("connectex: timed out")},
			domain.ErrCodeDriverDial,
		},
		{
			"a read failure is a query failure, not a dial",
			&net.OpError{Op: "read", Net: "tcp",
				Err: errors.New("connection reset")},
			domain.ErrCodeDriverQuery,
		},
		{
			"a driver error is a query failure",
			errors.New("Error 1045: Access denied"),
			domain.ErrCodeDriverQuery,
		},
		{
			"a wrapped dial failure still classifies",
			errors.Join(errors.New("outer"),
				&net.OpError{Op: "dial", Net: "tcp", Err: errors.New("timed out")}),
			domain.ErrCodeDriverDial,
		},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			coded, ok := conn.wrapQueryError(testCase.err).(*domain.Error)
			if !ok {
				t.Fatalf("want domain.Error, got %T", conn.wrapQueryError(testCase.err))
			}
			if coded.Code != testCase.code {
				t.Fatalf("code: want %s, got %s", testCase.code, coded.Code)
			}
		})
	}
}

func TestWrapQueryErrorCarriesEndpointAndReason(t *testing.T) {
	conn := &Conn{host: "db.local", port: 3307}

	dial := conn.wrapQueryError(&net.OpError{Op: "dial", Net: "tcp", Err: errors.New("timed out")})
	coded := dial.(*domain.Error)
	if coded.Params["host"] != "db.local" || coded.Params["port"] != 3307 {
		t.Fatalf("dial params: %+v", coded.Params)
	}

	query := conn.wrapQueryError(errors.New("Error 1146: table missing"))
	coded = query.(*domain.Error)
	if coded.Params["reason"] != "Error 1146: table missing" {
		t.Fatalf("query params: %+v", coded.Params)
	}
}
