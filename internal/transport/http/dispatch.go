package http

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"

	"github.com/ykan821/kingfisher/internal/domain"
)

// methodHandler executes one wire method.
type methodHandler func(ctx context.Context, params json.RawMessage) (any, error)

// serviceMethods reflects a service into wire handlers: every exported
// method shaped like
//
//	func (ctx context.Context[, req T]) (Resp, error)
//
// becomes "<prefix>.<lower-cased method name>".
func serviceMethods(prefix string, service any) map[string]methodHandler {
	handlers := make(map[string]methodHandler)
	serviceType := reflect.TypeOf(service)
	for index := 0; index < serviceType.NumMethod(); index++ {
		method := serviceType.Method(index)
		handler, ok := buildMethodHandler(reflect.ValueOf(service).Method(index))
		if !ok {
			continue // not service-shaped; not part of the wire contract
		}
		handlers[prefix+"."+lowerFirst(method.Name)] = handler
	}
	return handlers
}

func buildMethodHandler(fn reflect.Value) (methodHandler, bool) {
	fnType := fn.Type()

	ctxType := reflect.TypeOf((*context.Context)(nil)).Elem()
	errorType := reflect.TypeOf((*error)(nil)).Elem()

	switch {
	case fnType.NumIn() == 1 && fnType.In(0) == ctxType && fnType.NumOut() == 2 && fnType.Out(1) == errorType:
		return func(ctx context.Context, _ json.RawMessage) (any, error) {
			return call(fn, []reflect.Value{reflect.ValueOf(ctx)})
		}, true
	case fnType.NumIn() == 2 && fnType.In(0) == ctxType && fnType.In(1).Kind() == reflect.Struct &&
		fnType.NumOut() == 2 && fnType.Out(1) == errorType:
		requestType := fnType.In(1)
		return func(ctx context.Context, params json.RawMessage) (any, error) {
			request := reflect.New(requestType)
			if len(params) > 0 {
				if err := json.Unmarshal(params, request.Interface()); err != nil {
					return nil, domain.NewError(domain.ErrCodeRpcBadParams,
						map[string]any{"reason": err.Error()}, "")
				}
			}
			return call(fn, []reflect.Value{reflect.ValueOf(ctx), request.Elem()})
		}, true
	default:
		return nil, false
	}
}

func call(fn reflect.Value, args []reflect.Value) (any, error) {
	results := fn.Call(args)
	err, _ := results[1].Interface().(error)
	return results[0].Interface(), err
}

func lowerFirst(name string) string {
	return strings.ToLower(name[:1]) + name[1:]
}
