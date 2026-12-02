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
	created INTEGER NOT NULL,
	last_seen INTEGER NOT NULL,
	UNIQUE (issuer, subject)
);
CREATE TABLE IF NOT EXISTS sessions (
	hash TEXT PRIMARY KEY,
	kind TEXT NOT NULL,
	tenant TEXT NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
	expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_tenant ON sessions (tenant);
CREATE TABLE IF NOT EXISTS session_links (
	parent TEXT NOT NULL,
	child TEXT NOT NULL,
	PRIMARY KEY (parent, child)
);
CREATE TABLE IF NOT EXISTS enter_codes (
	hash TEXT PRIMARY KEY,
	tenant TEXT NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
	session_expires INTEGER NOT NULL,
	expires INTEGER NOT NULL
);
`

type Tenant struct {
	ID       tenant.ID `json:"id"`
	Issuer   string    `json:"issuer"`
	Subject  string    `json:"-"`
	Provider string    `json:"provider"`
	Email    string    `json:"email"`
	Name     string    `json:"name"`
	Created  time.Time `json:"created"`
	LastSeen time.Time `json:"lastSeen"`
}

type Session struct {
	Kind    string
	Tenant  tenant.ID
	Expires time.Time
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
		INSERT INTO tenants (id, issuer, subject, provider, email, name, created, last_seen)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET email = excluded.email, name = excluded.name, last_seen = excluded.last_seen`,
		t.ID, t.Issuer, t.Subject, t.Provider, t.Email, t.Name, t.Created.Unix(), t.LastSeen.Unix())
	if err != nil {
		return Tenant{}, false, fmt.Errorf("upsert tenant: %w", err)
	}
	got, err := s.tenant(ctx, t.ID)
	return got, created, err
}

const tenantColumns = `id, issuer, subject, provider, email, name, created, last_seen`

func scanTenant(row interface{ Scan(...any) error }) (Tenant, error) {
	var t Tenant
	var created, seen int64
	if err := row.Scan(&t.ID, &t.Issuer, &t.Subject, &t.Provider, &t.Email, &t.Name, &created, &seen); err != nil {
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

func (s *store) touch(ctx context.Context, id tenant.ID, now time.Time) error {
	if _, err := s.db.ExecContext(ctx, `UPDATE tenants SET last_seen = MAX(last_seen, ?) WHERE id = ?`, now.Unix(), id); err != nil {
		return fmt.Errorf("touch %s: %w", id, err)
	}
	return nil
}

func (s *store) putSession(ctx context.Context, hash string, sess Session) error {
	if _, err := s.db.ExecContext(ctx, `INSERT INTO sessions (hash, kind, tenant, expires) VALUES (?, ?, ?, ?)`,
		hash, sess.Kind, sess.Tenant, sess.Expires.Unix()); err != nil {
		return fmt.Errorf("put session: %w", err)
	}
	return nil
}

func (s *store) session(ctx context.Context, hash, kind string, now time.Time) (Session, error) {
	var sess Session
	var expires int64
	err := s.db.QueryRowContext(ctx, `
		SELECT kind, tenant, expires FROM sessions
		WHERE hash = ? AND kind = ? AND expires > ?`, hash, kind, now.Unix()).
		Scan(&sess.Kind, &sess.Tenant, &expires)
	if errors.Is(err, sql.ErrNoRows) {
		return Session{}, errNotFound
	}
	if err != nil {
		return Session{}, fmt.Errorf("session: %w", err)
	}
	sess.Expires = time.Unix(expires, 0).UTC()
	return sess, nil
}

func (s *store) endBrowserSessions(ctx context.Context, hash string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin logout: %w", err)
	}
	defer tx.Rollback()
	parent := hash
	err = tx.QueryRowContext(ctx, `SELECT parent FROM session_links WHERE child = ?`, hash).Scan(&parent)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("find portal session: %w", err)
	}
	for _, query := range []string{
		`DELETE FROM enter_codes WHERE hash IN (SELECT child FROM session_links WHERE parent = ?1)`,
		`DELETE FROM sessions WHERE hash = ?1 OR hash IN (SELECT child FROM session_links WHERE parent = ?1)`,
		`DELETE FROM session_links WHERE parent = ?1`,
	} {
		if _, err := tx.ExecContext(ctx, query, parent); err != nil {
			return fmt.Errorf("end browser sessions: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit logout: %w", err)
	}
	return nil
}

func (s *store) putEnterCode(ctx context.Context, hash, parent string, id tenant.ID, sessionExpires, expires time.Time) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin enter code: %w", err)
	}
	defer tx.Rollback()
	result, err := tx.ExecContext(ctx, `INSERT INTO enter_codes (hash, tenant, session_expires, expires)
		SELECT ?, tenant, ?, ? FROM sessions WHERE hash = ? AND tenant = ?`, hash, sessionExpires.Unix(), expires.Unix(), parent, id)
	if err != nil {
		return fmt.Errorf("put enter code: %w", err)
	}
	if n, _ := result.RowsAffected(); n == 0 {
		return errNotFound
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO session_links (parent, child) VALUES (?, ?)`, parent, hash); err != nil {
		return fmt.Errorf("link enter code: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit enter code: %w", err)
	}
	return nil
}

func (s *store) redeemEnterCode(ctx context.Context, hash, workspaceHash string, now time.Time) (time.Time, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return time.Time{}, fmt.Errorf("begin workspace session: %w", err)
	}
	defer tx.Rollback()
	var id tenant.ID
	var expires int64
	err = tx.QueryRowContext(ctx, `DELETE FROM enter_codes WHERE hash = ? AND expires > ? RETURNING tenant, session_expires`, hash, now.Unix()).Scan(&id, &expires)
	if errors.Is(err, sql.ErrNoRows) {
		return time.Time{}, errNotFound
	}
	if err != nil {
		return time.Time{}, fmt.Errorf("consume enter code: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO sessions (hash, kind, tenant, expires) VALUES (?, ?, ?, ?)`,
		workspaceHash, kindWorkspace, id, expires); err != nil {
		return time.Time{}, fmt.Errorf("create workspace session: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `UPDATE session_links SET child = ? WHERE child = ?`, workspaceHash, hash); err != nil {
		return time.Time{}, fmt.Errorf("link workspace session: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return time.Time{}, fmt.Errorf("commit workspace session: %w", err)
	}
	return time.Unix(expires, 0).UTC(), nil
}

func (s *store) prune(ctx context.Context, now time.Time) error {
	for _, q := range []string{
		`DELETE FROM sessions WHERE expires <= ?`,
		`DELETE FROM enter_codes WHERE expires <= ?`,
		`DELETE FROM session_links WHERE parent NOT IN (SELECT hash FROM sessions) AND child NOT IN (SELECT hash FROM sessions)`,
	} {
		if _, err := s.db.ExecContext(ctx, q, now.Unix()); err != nil {
			return fmt.Errorf("prune: %w", err)
		}
	}
	return nil
}
