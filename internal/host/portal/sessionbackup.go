package portal

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"loftbox/internal/shared/sessionarchive"
	"loftbox/internal/shared/tenant"
)

const maxManifestBytes = 16 << 20

var backupIDPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)

type SessionBackup struct {
	ID       string                   `json:"id"`
	StoredAt time.Time                `json:"storedAt"`
	Bytes    int64                    `json:"bytes"`
	Manifest *sessionarchive.Manifest `json:"manifest,omitempty"`
}

func (l layout) sessionBackups(id tenant.ID) string {
	return filepath.Join(l.tenantDir(id), "session-backups")
}

func (l layout) sessionBackupPath(id tenant.ID, backupID string) string {
	return filepath.Join(l.sessionBackups(id), backupID+".zip")
}

func manifestID(manifest sessionarchive.Manifest) string {
	manifest.CapturedAt = time.Time{}
	data, _ := json.Marshal(manifest)
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func validateSessionMetadata(session sessionarchive.Session) bool {
	if !sessionarchive.ValidSessionID(session.ID) {
		return false
	}
	switch session.History {
	case sessionarchive.HistoryCaptured, sessionarchive.HistoryPending:
		return ValidAgentName(session.Agent)
	case sessionarchive.HistoryUnreadable:
		return session.Agent == "" || ValidAgentName(session.Agent)
	default:
		return false
	}
}

func validCoverage(coverage sessionarchive.Coverage) bool {
	if !ValidAgentName(coverage.Agent) {
		return false
	}
	switch coverage.State {
	case "listed", "not-checked", "unsupported", "locked", "sign-in", "unavailable":
		return true
	default:
		return false
	}
}

func readBackupManifest(files []*zip.File, id tenant.ID) (sessionarchive.Manifest, error) {
	var file *zip.File
	for _, f := range files {
		if f.Name == sessionarchive.ManifestName {
			if file != nil {
				return sessionarchive.Manifest{}, errors.New("duplicate backup manifest")
			}
			file = f
		}
	}
	if file == nil || file.UncompressedSize64 > maxManifestBytes {
		return sessionarchive.Manifest{}, errors.New("missing or oversized backup manifest")
	}
	r, err := file.Open()
	if err != nil {
		return sessionarchive.Manifest{}, fmt.Errorf("open backup manifest: %w", err)
	}
	defer r.Close()
	data, err := io.ReadAll(io.LimitReader(r, maxManifestBytes+1))
	if err != nil {
		return sessionarchive.Manifest{}, fmt.Errorf("read backup manifest: %w", err)
	}
	if len(data) > maxManifestBytes {
		return sessionarchive.Manifest{}, errors.New("oversized backup manifest")
	}
	var manifest sessionarchive.Manifest
	if err := json.Unmarshal(data, &manifest); err != nil {
		return sessionarchive.Manifest{}, fmt.Errorf("decode backup manifest: %w", err)
	}
	if manifest.Version != sessionarchive.Version || manifest.Tenant != id || manifest.CapturedAt.IsZero() {
		return sessionarchive.Manifest{}, errors.New("backup manifest identity mismatch")
	}
	for _, agent := range manifest.Agents {
		if !validCoverage(agent) {
			return sessionarchive.Manifest{}, errors.New("invalid backup discovery coverage")
		}
	}
	return manifest, nil
}

func verifySessionArchive(ctx context.Context, path string, id tenant.ID, maxBytes int64) (sessionarchive.Manifest, error) {
	z, err := zip.OpenReader(path)
	if err != nil {
		return sessionarchive.Manifest{}, fmt.Errorf("open session backup: %w", err)
	}
	defer z.Close()
	manifest, err := readBackupManifest(z.File, id)
	if err != nil {
		return manifest, err
	}
	entries := make(map[string]sessionarchive.Entry)
	seen := make(map[string]bool)
	for _, entry := range manifest.Sessions {
		if !validateSessionMetadata(entry.Session) || seen[entry.ID] {
			return manifest, errors.New("invalid or duplicate session in backup manifest")
		}
		seen[entry.ID] = true
		if entry.History == sessionarchive.HistoryPending {
			if entry.SHA256 != "" || entry.Bytes != 0 {
				return manifest, errors.New("pending session unexpectedly has a backup file")
			}
			continue
		}
		if entry.Bytes < 0 || entry.Bytes > maxBytes || !backupIDPattern.MatchString(entry.SHA256) {
			return manifest, errors.New("invalid backup file metadata")
		}
		maxBytes -= entry.Bytes
		entries[sessionarchive.EntryName(entry.ID)] = entry
	}
	for _, file := range z.File {
		if err := ctx.Err(); err != nil {
			return manifest, err
		}
		if file.Name == sessionarchive.ManifestName {
			continue
		}
		entry, ok := entries[file.Name]
		if !ok || file.UncompressedSize64 != uint64(entry.Bytes) || !file.Mode().IsRegular() {
			return manifest, errors.New("unexpected file in session backup")
		}
		if err := verifyArchiveFile(file, entry); err != nil {
			return manifest, err
		}
		delete(entries, file.Name)
	}
	if len(entries) != 0 {
		return manifest, errors.New("session backup is missing files")
	}
	return manifest, nil
}

func verifyArchiveFile(file *zip.File, entry sessionarchive.Entry) error {
	r, err := file.Open()
	if err != nil {
		return fmt.Errorf("open backup entry: %w", err)
	}
	defer r.Close()
	hash := sha256.New()
	n, err := io.Copy(hash, io.LimitReader(r, entry.Bytes+1))
	if err != nil {
		return fmt.Errorf("read backup entry: %w", err)
	}
	if n != entry.Bytes || hex.EncodeToString(hash.Sum(nil)) != entry.SHA256 {
		return errors.New("session backup checksum mismatch")
	}
	return nil
}

func (l layout) listSessionBackups(id tenant.ID) ([]SessionBackup, error) {
	backups := []SessionBackup{}
	entries, err := os.ReadDir(l.sessionBackups(id))
	if errors.Is(err, os.ErrNotExist) {
		return backups, nil
	}
	if err != nil {
		return nil, fmt.Errorf("list session backups: %w", err)
	}
	for _, entry := range entries {
		backupID, ok := strings.CutSuffix(entry.Name(), ".zip")
		if !ok || entry.IsDir() || !backupIDPattern.MatchString(backupID) {
			continue
		}
		info, err := entry.Info()
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		backup := SessionBackup{ID: backupID, StoredAt: info.ModTime(), Bytes: info.Size()}
		z, err := zip.OpenReader(l.sessionBackupPath(id, backupID))
		if err == nil {
			manifest, err := readBackupManifest(z.File, id)
			_ = z.Close()
			if err == nil && manifestID(manifest) == backupID {
				backup.Manifest = &manifest
			}
		}
		backups = append(backups, backup)
	}
	sort.Slice(backups, func(i, j int) bool { return backups[i].StoredAt.After(backups[j].StoredAt) })
	return backups, nil
}

func (m *manager) captureSessionBackup(ctx context.Context, id tenant.ID, v *vm, native, automatic bool) (SessionBackup, error) {
	if m.sessionControl == nil {
		return SessionBackup{}, errWorkspaceNotRunning
	}
	if !v.backupMu.TryLock() {
		return SessionBackup{}, errors.New("another session backup is running")
	}
	defer v.backupMu.Unlock()
	timeout := 30 * time.Second
	if native {
		timeout = 5 * time.Minute
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	m.mu.Lock()
	if m.vms[id] != v || v.state != Running || v.stopping {
		m.mu.Unlock()
		return SessionBackup{}, errWorkspaceNotRunning
	}
	if !automatic {
		v.lastAction = m.clock.Now()
	}
	dir := m.layout.sessionBackups(id)
	err := os.MkdirAll(dir, 0o700)
	m.mu.Unlock()
	if err != nil {
		return SessionBackup{}, fmt.Errorf("create session backup directory: %w", err)
	}
	stage, err := os.CreateTemp(dir, ".capture-")
	if err != nil {
		return SessionBackup{}, fmt.Errorf("create session backup: %w", err)
	}
	defer func() { _ = stage.Close(); _ = os.Remove(stage.Name()) }()
	if err := m.transferSessionBackup(ctx, id, v, native, stage); err != nil {
		return SessionBackup{}, err
	}
	if err := stage.Sync(); err != nil {
		return SessionBackup{}, fmt.Errorf("sync session backup: %w", err)
	}
	if err := stage.Close(); err != nil {
		return SessionBackup{}, fmt.Errorf("close session backup: %w", err)
	}
	manifest, err := verifySessionArchive(ctx, stage.Name(), id, int64(m.stateMiB)<<20)
	if err != nil {
		return SessionBackup{}, err
	}
	backupID := manifestID(manifest)
	final := m.layout.sessionBackupPath(id, backupID)
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.vms[id] != v || v.stopping {
		return SessionBackup{}, errWorkspaceNotRunning
	}
	if err := os.Rename(stage.Name(), final); err != nil {
		return SessionBackup{}, fmt.Errorf("publish session backup: %w", err)
	}
	info, err := os.Stat(final)
	if err != nil {
		return SessionBackup{}, fmt.Errorf("stat session backup: %w", err)
	}
	return SessionBackup{ID: backupID, StoredAt: info.ModTime(), Bytes: info.Size(), Manifest: &manifest}, nil
}

func (m *manager) backupBeforeIdleStop(ctx context.Context, id tenant.ID, v *vm) {
	backup, err := m.captureSessionBackup(ctx, id, v, false, true)
	if err != nil {
		m.log.Warn("session backup before stop failed", "tenant", id, "err", err)
		m.record(ctx, id, "session-backup-failed", "before idle stop")
		return
	}
	m.record(ctx, id, "session-backup", backup.ID+" before idle stop")
}

func (m *manager) transferSessionBackup(ctx context.Context, id tenant.ID, v *vm, native bool, stage *os.File) error {
	r, err := m.sessionControl.Backup(ctx, v.slot, id, v.key, native)
	if err != nil {
		return err
	}
	defer r.Close()
	limit := (int64(m.stateMiB) << 20) + (2 * maxManifestBytes)
	n, err := io.Copy(stage, io.LimitReader(r, limit+1))
	if err != nil {
		return fmt.Errorf("transfer session backup: %w", err)
	}
	if n > limit {
		return errors.New("session backup exceeds tenant volume size")
	}
	return nil
}
