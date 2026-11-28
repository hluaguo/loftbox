//go:build linux

package pty

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"sync"
	"syscall"

	"golang.org/x/sys/unix"
)

func openPTY() (master, slave *os.File, err error) {
	ptmx, err := os.OpenFile("/dev/ptmx", os.O_RDWR|syscall.O_NOCTTY|syscall.O_CLOEXEC, 0)
	if err != nil {
		return nil, nil, fmt.Errorf("open /dev/ptmx: %w", err)
	}
	if err := unix.IoctlSetPointerInt(int(ptmx.Fd()), unix.TIOCSPTLCK, 0); err != nil {
		ptmx.Close()
		return nil, nil, fmt.Errorf("unlock pty: %w", err)
	}
	ptn, err := unix.IoctlGetInt(int(ptmx.Fd()), unix.TIOCGPTN)
	if err != nil {
		ptmx.Close()
		return nil, nil, fmt.Errorf("pty number: %w", err)
	}
	pts, err := os.OpenFile(fmt.Sprintf("/dev/pts/%d", ptn), os.O_RDWR|syscall.O_NOCTTY|syscall.O_CLOEXEC, 0)
	if err != nil {
		ptmx.Close()
		return nil, nil, fmt.Errorf("open /dev/pts/%d: %w", ptn, err)
	}
	_ = unix.IoctlSetWinsize(int(ptmx.Fd()), unix.TIOCSWINSZ, &unix.Winsize{Row: 24, Col: 80})
	return ptmx, pts, nil
}

func Run(ctx context.Context, in io.Reader, out io.Writer, shell string) error {
	if shell == "" {
		shell = os.Getenv("SHELL")
	}
	if shell == "" {
		shell = "/bin/sh"
	}
	master, slave, err := openPTY()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	cmd := exec.CommandContext(ctx, shell, "-l")
	cmd.Stdin = slave
	cmd.Stdout = slave
	cmd.Stderr = slave
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true, Setctty: true, Ctty: 0}
	if err := cmd.Start(); err != nil {
		slave.Close()
		master.Close()
		return fmt.Errorf("start shell %s: %w", shell, err)
	}
	slave.Close()

	var writeMu sync.Mutex
	pumpOut := make(chan error, 1)
	go func() {
		buf := make([]byte, 32<<10)
		for {
			n, rerr := master.Read(buf)
			if n > 0 {
				writeMu.Lock()
				werr := writeFrame(out, frameData, buf[:n])
				writeMu.Unlock()
				if werr != nil {
					pumpOut <- werr
					return
				}
			}
			if rerr != nil {
				pumpOut <- nil
				return
			}
		}
	}()

	pumpIn := make(chan error, 1)
	go func() {
		for {
			kind, payload, rerr := readFrame(in)
			if rerr != nil {
				if errors.Is(rerr, io.EOF) {
					pumpIn <- nil
				} else {
					pumpIn <- rerr
				}
				return
			}
			switch kind {
			case frameData:
				if _, werr := master.Write(payload); werr != nil {
					pumpIn <- nil
					return
				}
			case frameResize:
				cols, rows, derr := decodeResize(payload)
				if derr == nil && cols > 0 && rows > 0 {
					_ = unix.IoctlSetWinsize(int(master.Fd()), unix.TIOCSWINSZ, &unix.Winsize{Row: rows, Col: cols})
				}
			}
		}
	}()

	waitDone := make(chan error, 1)
	go func() { waitDone <- cmd.Wait() }()

	select {
	case err := <-pumpIn:
		cancel()
		master.Close()
		<-waitDone
		return err
	case err := <-pumpOut:
		cancel()
		master.Close()
		<-waitDone
		return err
	case <-waitDone:
		<-pumpOut
		master.Close()
		return nil
	case <-ctx.Done():
		master.Close()
		<-waitDone
		return ctx.Err()
	}
}
