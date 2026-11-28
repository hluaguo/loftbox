package vault

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"

	"loftbox/internal/guest/setup"
	"loftbox/internal/shared/secret"
)

type System interface {
	Format(ctx context.Context, container string, key secret.Value) error
	Open(ctx context.Context, container, mapper string, key secret.Value) error
	Close(ctx context.Context, mapper string) error
	Mappings(agent string) ([]string, error)
	Mkfs(ctx context.Context, mapper string) error
	Mount(mapper, target string) error
	Unmount(target string) error
	Mounted(target string) (bool, error)
	Own(path, user string) error
}

type Helper struct {
	Paths      Paths
	AgentsFile string
	System     System
}

func (h *Helper) Serve(ctx context.Context, rw io.ReadWriter) error {
	head, key, err := readRequest(rw)
	if err == nil {
		err = h.do(ctx, head, key)
	}
	if wErr := writeReply(rw, err); wErr != nil {
		return errors.Join(err, wErr)
	}
	return err
}

func (h *Helper) do(ctx context.Context, head header, key secret.Value) error {
	if err := h.checkAgent(head.Agent); err != nil {
		return err
	}
	switch head.Op {
	case OpCreate:
		if key.IsZero() {
			return errors.New("create needs a key")
		}
		return h.create(ctx, head.Agent, key)
	case OpUnlock:
		if key.IsZero() {
			return errors.New("unlock needs a key")
		}
		return h.unlock(ctx, head.Agent, key)
	case OpReset:
		if key.IsZero() {
			return errors.New("reset needs a key")
		}
		if err := h.destroy(ctx, head.Agent); err != nil {
			return err
		}
		return h.create(ctx, head.Agent, key)
	default:
		return fmt.Errorf("unknown vault op %q", head.Op)
	}
}

func (h *Helper) checkAgent(name string) error {
	if !ValidAgent(name) {
		return fmt.Errorf("invalid agent name %q", name)
	}
	data, err := os.ReadFile(h.AgentsFile)
	if err != nil {
		return fmt.Errorf("read agents: %w", err)
	}
	var agents setup.RuntimeAgents
	if err := json.Unmarshal(data, &agents); err != nil {
		return fmt.Errorf("decode agents: %w", err)
	}
	for _, a := range agents.Agents {
		if a.Name == name {
			if a.SignIn != "user" {
				return fmt.Errorf("agent %s is not on user sign-in", name)
			}
			return nil
		}
	}
	return fmt.Errorf("unknown agent %q", name)
}

func (h *Helper) create(ctx context.Context, agent string, key secret.Value) (err error) {
	container := h.Paths.Container(agent)
	if _, statErr := os.Stat(container); statErr == nil {
		return ErrExists
	} else if !errors.Is(statErr, fs.ErrNotExist) {
		return fmt.Errorf("stat vault: %w", statErr)
	}
	f, err := os.OpenFile(container, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return fmt.Errorf("create vault: %w", err)
	}
	mapper, err := newMapper(agent)
	if err != nil {
		f.Close()
		_ = os.Remove(container)
		return err
	}
	defer func() {
		if err != nil {
			_ = h.System.Close(ctx, mapper)
			_ = os.Remove(container)
		}
	}()
	if err := f.Truncate(ContainerSize); err != nil {
		f.Close()
		return fmt.Errorf("size vault: %w", err)
	}
	if err := f.Close(); err != nil {
		return fmt.Errorf("create vault: %w", err)
	}
	if err := h.System.Format(ctx, container, key); err != nil {
		return err
	}
	if err := h.System.Open(ctx, container, mapper, key); err != nil {
		return err
	}
	if err := h.System.Mkfs(ctx, mapper); err != nil {
		return err
	}
	return h.mount(agent, mapper)
}

func (h *Helper) unlock(ctx context.Context, agent string, key secret.Value) error {
	container := h.Paths.Container(agent)
	if _, err := os.Stat(container); errors.Is(err, fs.ErrNotExist) {
		return ErrAbsent
	} else if err != nil {
		return fmt.Errorf("stat vault: %w", err)
	}
	mounted, err := h.System.Mounted(h.Paths.Target(agent))
	if err != nil {
		return err
	}
	if mounted {
		return nil
	}
	if err := h.closeAll(ctx, agent); err != nil {
		return err
	}
	mapper, err := newMapper(agent)
	if err != nil {
		return err
	}
	if err := h.System.Open(ctx, container, mapper, key); err != nil {
		return err
	}
	if err := h.mount(agent, mapper); err != nil {
		_ = h.System.Close(ctx, mapper)
		return err
	}
	return nil
}

func (h *Helper) closeAll(ctx context.Context, agent string) error {
	mappers, err := h.System.Mappings(agent)
	if err != nil {
		return err
	}
	for _, m := range mappers {
		if err := h.System.Close(ctx, m); err != nil {
			return err
		}
	}
	return nil
}

func (h *Helper) mount(agent, mapper string) error {
	target := h.Paths.Target(agent)
	if err := h.System.Mount(mapper, target); err != nil {
		return err
	}
	if err := h.System.Own(target, "agent-"+agent); err != nil {
		_ = h.System.Unmount(target)
		return err
	}
	return nil
}

func (h *Helper) destroy(ctx context.Context, agent string) error {
	target := h.Paths.Target(agent)
	mounted, err := h.System.Mounted(target)
	if err != nil {
		return err
	}
	if mounted {
		if err := h.System.Unmount(target); err != nil {
			return err
		}
	}
	if err := h.closeAll(ctx, agent); err != nil {
		return err
	}
	if err := os.Remove(h.Paths.Container(agent)); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("remove vault: %w", err)
	}
	return nil
}
