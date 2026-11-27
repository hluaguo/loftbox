package portal

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	_ "modernc.org/sqlite"

	"loftbox/internal/shared/tenant"
)

const schema = `
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
CREATE TABLE IF NOT EXISTS tenants (
	id TEXT PRIMARY KEY,
	issuer TEXT NOT NULL,
	subject TEXT NOT NULL,
	provider TEXT NOT NULL,
	email TEXT NOT NULL,
	name TEXT NOT NULL,
	role TEXT NOT NULL,
	suspended INTEGER NOT NULL DEFAULT 0,
	created INTEGER NOT NULL,
	last_seen INTEGER NOT NULL,
	UNIQUE (issuer, subject)
);
CREATE TABLE IF NOT EXISTS sessions (
	hash TEXT PRIMARY KEY,
	kind TEXT NOT NULL,
	tenant TEXT NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
	role TEXT NOT NULL,
	expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_tenant ON sessions (tenant);
CREATE TABLE IF NOT EXISTS enter_codes (
	hash TEXT PRIMARY KEY,
	tenant TEXT NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
	session_expires INTEGER NOT NULL,
	expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
	ts INTEGER NOT NULL,
	tenant TEXT NOT NULL,
	kind TEXT NOT NULL,
	detail TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_ts ON events (ts);
`

type Role string

const (
	RoleUser  Role = "user"
	RoleAdmin Role = "admin"
)

type Tenant struct {
	ID        tenant.ID `json:"id"`
	Issuer    string    `json:"issuer"`
	Subject   string    `json:"-"`
	Provider  string    `json:"provider"`
	Email     string    `json:"email"`
	Name      string    `json:"name"`
	Role      Role      `json:"role"`
	Suspended bool      `json:"suspended"`
	Created   time.Time `json:"created"`
	LastSeen  time.Time `json:"lastSeen"`
}

type Session struct {
	Kind    string
	Tenant  tenant.ID
	Role    Role
	Expires time.Time
}

type Event struct {
	TS     time.Time `json:"ts"`
	Tenant tenant.ID `json:"tenant"`
	Kind   string    `json:"kind"`
	Detail string    `json:"detail"`
}

var errNotFound = errors.New("not found")

type store struct{ db *sql.DB }

func openStore(ctx context.Context, path string) (*store, error) {
	db, err := sql.Open("sqlite", path+"?_pragma=foreign_keys(1)")
	if err != nil {
		return nil, fmt.Errorf("open %s: %w", path, err)
	}
	db.SetMaxOpenConns(1)
	if _, err := db.ExecContext(ctx, schema); err != nil {
		db.Close()
		return nil, fmt.Errorf("migrate %s: %w", path, err)
	}
	return &store{db: db}, nil
}

func (s *store) close() error { return s.db.Close() }

func (s *store) upsertTenant(ctx context.Context, t Tenant) (Tenant, bool, error) {
	var created bool
	err := s.db.QueryRowContext(ctx, `SELECT 1 FROM tenants WHERE id = ?`, t.ID).Scan(new(int))
	if errors.Is(err, sql.ErrNoRows) {
		created = true
	} else if err != nil {
		return Tenant{}, false, fmt.Errorf("lookup tenant: %w", err)
	}
	_, err = s.db.ExecContext(ctx, `
		INSERT INTO tenants (id, issuer, subject, provider, email, name, role, created, last_seen)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET email = excluded.email, name = excluded.name, role = excluded.role, last_seen = excluded.last_seen`,
		t.ID, t.Issuer, t.Subject, t.Provider, t.Email, t.Name, t.Role, t.Created.Unix(), t.LastSeen.Unix())
	if err != nil {
		return Tenant{}, false, fmt.Errorf("upsert tenant: %w", err)
	}
	got, err := s.tenant(ctx, t.ID)
	return got, created, err
}

const tenantColumns = `id, issuer, subject, provider, email, name, role, suspended, created, last_seen`

func scanTenant(row interface{ Scan(...any) error }) (Tenant, error) {
	var t Tenant
	var created, seen int64
	if err := row.Scan(&t.ID, &t.Issuer, &t.Subject, &t.Provider, &t.Email, &t.Name, &t.Role, &t.Suspended, &created, &seen); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Tenant{}, errNotFound
		}
		return Tenant{}, fmt.Errorf("scan tenant: %w", err)
	}
	t.Created, t.LastSeen = time.Unix(created, 0).UTC(), time.Unix(seen, 0).UTC()
	return t, nil
}

func (s *store) tenant(ctx context.Context, id tenant.ID) (Tenant, error) {
	return scanTenant(s.db.QueryRowContext(ctx, `SELECT `+tenantColumns+` FROM tenants WHERE id = ?`, id))
}

func (s *store) tenants(ctx context.Context) ([]Tenant, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+tenantColumns+` FROM tenants ORDER BY last_seen DESC`)
	if err != nil {
		return nil, fmt.Errorf("list tenants: %w", err)
	}
	defer rows.Close()
	out := []Tenant{}
	for rows.Next() {
		t, err := scanTenant(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func (s *store) setSuspended(ctx context.Context, id tenant.ID, suspended bool) error {
	res, err := s.db.ExecContext(ctx, `UPDATE tenants SET suspended = ? WHERE id = ?`, suspended, id)
	if err != nil {
		return fmt.Errorf("suspend %s: %w", id, err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return errNotFound
	}
	if suspended {
		return s.deleteSessions(ctx, id)
	}
	return nil
}

func (s *store) deleteTenant(ctx context.Context, id tenant.ID) error {
	if _, err := s.db.ExecContext(ctx, `DELETE FROM tenants WHERE id = ?`, id); err != nil {
		return fmt.Errorf("delete tenant %s: %w", id, err)
	}
	return nil
}

func (s *store) touch(ctx context.Context, id tenant.ID, now time.Time) error {
	if _, err := s.db.ExecContext(ctx, `UPDATE tenants SET last_seen = MAX(last_seen, ?) WHERE id = ?`, now.Unix(), id); err != nil {
		return fmt.Errorf("touch %s: %w", id, err)
	}
	return nil
}

func (s *store) putSession(ctx context.Context, hash string, sess Session) error {
	if _, err := s.db.ExecContext(ctx, `INSERT INTO sessions (hash, kind, tenant, role, expires) VALUES (?, ?, ?, ?, ?)`,
		hash, sess.Kind, sess.Tenant, sess.Role, sess.Expires.Unix()); err != nil {
		return fmt.Errorf("put session: %w", err)
	}
	return nil
}

func (s *store) session(ctx context.Context, hash, kind string, now time.Time) (Session, error) {
	var sess Session
	var expires int64
	err := s.db.QueryRowContext(ctx, `
		SELECT s.kind, s.tenant, s.role, s.expires FROM sessions s JOIN tenants t ON t.id = s.tenant
		WHERE s.hash = ? AND s.kind = ? AND s.expires > ? AND t.suspended = 0`, hash, kind, now.Unix()).
		Scan(&sess.Kind, &sess.Tenant, &sess.Role, &expires)
	if errors.Is(err, sql.ErrNoRows) {
		return Session{}, errNotFound
	}
	if err != nil {
		return Session{}, fmt.Errorf("session: %w", err)
	}
	sess.Expires = time.Unix(expires, 0).UTC()
	return sess, nil
}

func (s *store) deleteSession(ctx context.Context, hash string) error {
	if _, err := s.db.ExecContext(ctx, `DELETE FROM sessions WHERE hash = ?`, hash); err != nil {
		return fmt.Errorf("delete session: %w", err)
	}
	return nil
}

func (s *store) deleteSessions(ctx context.Context, id tenant.ID) error {
	if _, err := s.db.ExecContext(ctx, `DELETE FROM sessions WHERE tenant = ?`, id); err != nil {
		return fmt.Errorf("delete sessions: %w", err)
	}
	if _, err := s.db.ExecContext(ctx, `DELETE FROM enter_codes WHERE tenant = ?`, id); err != nil {
		return fmt.Errorf("delete enter codes: %w", err)
	}
	return nil
}

func (s *store) putEnterCode(ctx context.Context, hash string, id tenant.ID, sessionExpires, expires time.Time) error {
	if _, err := s.db.ExecContext(ctx, `INSERT INTO enter_codes (hash, tenant, session_expires, expires) VALUES (?, ?, ?, ?)`,
		hash, id, sessionExpires.Unix(), expires.Unix()); err != nil {
		return fmt.Errorf("put enter code: %w", err)
	}
	return nil
}

func (s *store) redeemEnterCode(ctx context.Context, hash string, now time.Time) (tenant.ID, time.Time, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", time.Time{}, fmt.Errorf("begin: %w", err)
	}
	defer tx.Rollback()
	var id tenant.ID
	var sessionExpires, expires int64
	err = tx.QueryRowContext(ctx, `SELECT tenant, session_expires, expires FROM enter_codes WHERE hash = ?`, hash).Scan(&id, &sessionExpires, &expires)
	if errors.Is(err, sql.ErrNoRows) {
		return "", time.Time{}, errNotFound
	}
	if err != nil {
		return "", time.Time{}, fmt.Errorf("enter code: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM enter_codes WHERE hash = ?`, hash); err != nil {
		return "", time.Time{}, fmt.Errorf("consume enter code: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return "", time.Time{}, fmt.Errorf("commit: %w", err)
	}
	if expires <= now.Unix() {
		return "", time.Time{}, errNotFound
	}
	return id, time.Unix(sessionExpires, 0).UTC(), nil
}

func (s *store) prune(ctx context.Context, now time.Time) error {
	for _, q := range []string{`DELETE FROM sessions WHERE expires <= ?`, `DELETE FROM enter_codes WHERE expires <= ?`} {
		if _, err := s.db.ExecContext(ctx, q, now.Unix()); err != nil {
			return fmt.Errorf("prune: %w", err)
		}
	}
	return nil
}

func (s *store) event(ctx context.Context, e Event) error {
	if _, err := s.db.ExecContext(ctx, `INSERT INTO events (ts, tenant, kind, detail) VALUES (?, ?, ?, ?)`, e.TS.UnixMilli(), e.Tenant, e.Kind, e.Detail); err != nil {
		return fmt.Errorf("event: %w", err)
	}
	return nil
}

func (s *store) events(ctx context.Context, limit int) ([]Event, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT ts, tenant, kind, detail FROM events ORDER BY ts DESC LIMIT ?`, limit)
	if err != nil {
		return nil, fmt.Errorf("list events: %w", err)
	}
	defer rows.Close()
	out := []Event{}
	for rows.Next() {
		var e Event
		var ts int64
		if err := rows.Scan(&ts, &e.Tenant, &e.Kind, &e.Detail); err != nil {
			return nil, fmt.Errorf("scan event: %w", err)
		}
		e.TS = time.UnixMilli(ts).UTC()
		out = append(out, e)
	}
	return out, rows.Err()
}
