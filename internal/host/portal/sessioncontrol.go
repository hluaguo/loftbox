package portal

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"

	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/secret"
	"loftbox/internal/shared/sessionarchive"
	"loftbox/internal/shared/tenant"
)

var errWorkspaceNotRunning = errors.New("workspace is not running")
var errTaskNotRunning = errors.New("task is not running")

type SessionControl interface {
	Inventory(context.Context, addr.Slot, tenant.ID, secret.Value) (sessionarchive.Inventory, error)
	Backup(context.Context, addr.Slot, tenant.ID, secret.Value, bool) (io.ReadCloser, error)
	Cancel(context.Context, addr.Slot, tenant.ID, secret.Value, string) error
}

type HTTPSessionControl struct{ Client *http.Client }

func (c HTTPSessionControl) request(ctx context.Context, method string, slot addr.Slot, id tenant.ID, key secret.Value, suffix string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, slot.HostFwd().URL()+sessionarchive.ControlPath+suffix, nil)
	if err != nil {
		return nil, fmt.Errorf("session control request: %w", err)
	}
	req.Header.Set("X-Loftbox-Tenant", string(id))
	key.SetHeader(req.Header, "X-Loftbox-Key", "")
	sessionarchive.ControlKey(key).SetHeader(req.Header, sessionarchive.ControlHeader, "")
	res, err := c.Client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("session control: %w", err)
	}
	return res, nil
}

func (c HTTPSessionControl) Inventory(ctx context.Context, slot addr.Slot, id tenant.ID, key secret.Value) (sessionarchive.Inventory, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	res, err := c.request(ctx, http.MethodGet, slot, id, key, "")
	if err != nil {
		return sessionarchive.Inventory{}, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return sessionarchive.Inventory{}, fmt.Errorf("session inventory: status %d", res.StatusCode)
	}
	var inv sessionarchive.Inventory
	if err := json.NewDecoder(io.LimitReader(res.Body, maxManifestBytes+1)).Decode(&inv); err != nil {
		return sessionarchive.Inventory{}, fmt.Errorf("decode session inventory: %w", err)
	}
	return inv, nil
}

func (c HTTPSessionControl) Backup(ctx context.Context, slot addr.Slot, id tenant.ID, key secret.Value, native bool) (io.ReadCloser, error) {
	suffix := "/backup"
	if native {
		suffix += "?native=1"
	}
	res, err := c.request(ctx, http.MethodPost, slot, id, key, suffix)
	if err != nil {
		return nil, err
	}
	if res.StatusCode != http.StatusOK {
		_ = res.Body.Close()
		return nil, fmt.Errorf("session backup: status %d", res.StatusCode)
	}
	return res.Body, nil
}

func (c HTTPSessionControl) Cancel(ctx context.Context, slot addr.Slot, id tenant.ID, key secret.Value, sessionID string) error {
	if !sessionarchive.ValidSessionID(sessionID) {
		return errors.New("invalid task id")
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	res, err := c.request(ctx, http.MethodPost, slot, id, key, "/"+sessionID+"/cancel")
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusConflict {
		return errTaskNotRunning
	}
	if res.StatusCode != http.StatusNoContent {
		return fmt.Errorf("session cancellation: status %d", res.StatusCode)
	}
	return nil
}

func (m *manager) runningVM(id tenant.ID) (*vm, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	v := m.vms[id]
	return v, v != nil && v.state == Running && !v.stopping
}

func (m *manager) sessionInventory(ctx context.Context, id tenant.ID) (sessionarchive.Inventory, error) {
	v, ok := m.runningVM(id)
	if !ok || m.sessionControl == nil {
		return sessionarchive.Inventory{}, errWorkspaceNotRunning
	}
	return m.sessionControl.Inventory(ctx, v.slot, id, v.key)
}

func (m *manager) cancelSession(ctx context.Context, id tenant.ID, sessionID string) error {
	v, ok := m.runningVM(id)
	if !ok || m.sessionControl == nil {
		return errWorkspaceNotRunning
	}
	return m.sessionControl.Cancel(ctx, v.slot, id, v.key, sessionID)
}
