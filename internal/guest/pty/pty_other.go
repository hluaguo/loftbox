//go:build !linux

package pty

import (
	"context"
	"errors"
	"io"
)

func Run(context.Context, io.Reader, io.Writer, string) error {
	return errors.New("pty is only supported on Linux")
}

func RunExec(context.Context, io.Reader, io.Writer, []string) error {
	return errors.New("pty is only supported on Linux")
}
