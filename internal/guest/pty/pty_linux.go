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
	return run(ctx, in, out, []string{shell, "-l"}, nil)
}

func RunExec(ctx context.Context, in io.Reader, out io.Writer, base []string) error {
	if len(base) == 0 {
		return errors.New("pty exec: empty command")
	}
	e, err := readExec(in)
	if err != nil {
		return err
	}
	env, err := e.environ()
	if err != nil {
		return err
	}
	if os.Getenv("TERM") == "" {
		env = append(env, "TERM=xterm-256color")
	}
	argv := append(append([]string{}, base...), e.Args...)
	return run(ctx, in, out, argv, env)
}

func run(ctx context.Context, in io.Reader, out io.Writer, argv, extraEnv []string) error {
	shell := argv[0]
	master, slave, err := openPTY()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	cmd := exec.CommandContext(ctx, shell, argv[1:]...)
	if len(extraEnv) > 0 {
		cmd.Env = append(os.Environ(), extraEnv...)
	}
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
		if err != nil {
			cancel()
			master.Close()
			<-waitDone
			return err
		}
		select {
		case <-waitDone:
		case err := <-pumpIn:
			cancel()
			master.Close()
			<-waitDone
			return err
		}
		master.Close()
		return writeExit(out, &writeMu, cmd)
	case <-waitDone:
		<-pumpOut
		master.Close()
		return writeExit(out, &writeMu, cmd)
	case <-ctx.Done():
		master.Close()
		<-waitDone
		return ctx.Err()
	}
}

func writeExit(out io.Writer, mu *sync.Mutex, cmd *exec.Cmd) error {
	mu.Lock()
	defer mu.Unlock()
	return writeFrame(out, frameExit, encodeExit(cmd.ProcessState.ExitCode()))
}
