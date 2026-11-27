package a

import (
	"errors"
	"fmt"
)

type myErr struct{}

func (myErr) Error() string { return "" }

func F(err error, name string, n int, format string) []error {
	return []error{
		fmt.Errorf("open %s: %w", name, err),
		fmt.Errorf("open %s: %v", name, err), // want "error formatted without %w"
		fmt.Errorf("open: %s", err), // want "error formatted without %w"
		fmt.Errorf("%*d %w", n, n, err),
		fmt.Errorf("%d%% %v", n, myErr{}), // want "error formatted without %w"
		fmt.Errorf(format, err), // want "fmt.Errorf format must be a constant"
		fmt.Errorf("a %w and %w", err, errors.New("b")),
	}
}
