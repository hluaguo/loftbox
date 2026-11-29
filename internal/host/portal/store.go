package portal

import (
	"context"
	"database/sql"
	"encoding/json"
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
CREATE TABLE IF NOT EXISTS events (
	ts INTEGER NOT NULL,
	tenant TEXT NOT NULL,
	kind TEXT NOT NULL,
	detail TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_ts ON events (ts);
CREATE TABLE IF NOT EXISTS agent_policies (
	agent TEXT PRIMARY KEY,
	tenants TEXT NOT NULL,
	sign_in TEXT NOT NULL CHECK (sign_in IN ('gateway', 'user'))
);
CREATE TABLE IF NOT EXISTS agent_overrides (
	agent TEXT NOT NULL,
	tenant TEXT NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
	enabled INTEGER,
	sign_in TEXT CHECK (sign_in IS NULL OR sign_in IN ('gateway', 'user')),
	PRIMARY KEY (agent, tenant)
);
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

func (s *store) linkSessions(ctx context.Context, parent, child string) error {
	if _, err := s.db.ExecContext(ctx, `INSERT OR REPLACE INTO session_links (parent, child) VALUES (?, ?)`, parent, child); err != nil {
		return fmt.Errorf("link sessions: %w", err)
	}
	return nil
}

func (s *store) linkedSessions(ctx context.Context, parent string) ([]string, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT child FROM session_links WHERE parent = ?`, parent)
	if err != nil {
		return nil, fmt.Errorf("linked sessions: %w", err)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var child string
		if err := rows.Scan(&child); err != nil {
			return nil, fmt.Errorf("scan linked session: %w", err)
		}
		out = append(out, child)
	}
	return out, rows.Err()
}

func (s *store) linkedSessionsParents(ctx context.Context, child string) ([]string, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT parent FROM session_links WHERE child = ?`, child)
	if err != nil {
		return nil, fmt.Errorf("linked parents: %w", err)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var parent string
		if err := rows.Scan(&parent); err != nil {
			return nil, fmt.Errorf("scan linked parent: %w", err)
		}
		out = append(out, parent)
	}
	return out, rows.Err()
}

func (s *store) unlinkChild(ctx context.Context, child string) error {
	if _, err := s.db.ExecContext(ctx, `DELETE FROM session_links WHERE child = ?`, child); err != nil {
		return fmt.Errorf("unlink child: %w", err)
	}
	return nil
}

func (s *store) unlinkSessions(ctx context.Context, parent string) error {
	if _, err := s.db.ExecContext(ctx, `DELETE FROM session_links WHERE parent = ?`, parent); err != nil {
		return fmt.Errorf("unlink sessions: %w", err)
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

func (s *store) event(ctx context.Context, e Event) error {
	if _, err := s.db.ExecContext(ctx, `INSERT INTO events (ts, tenant, kind, detail) VALUES (?, ?, ?, ?)`, e.TS.UnixMilli(), e.Tenant, e.Kind, e.Detail); err != nil {
		return fmt.Errorf("event: %w", err)
	}
	return nil
}

func (s *store) events(ctx context.Context, since time.Time, limit int) ([]Event, error) {
	query := `SELECT ts, tenant, kind, detail FROM events`
	args := []any{}
	if !since.IsZero() {
		query += ` WHERE ts >= ?`
		args = append(args, since.UnixMilli())
	}
	query += ` ORDER BY ts DESC LIMIT ?`
	args = append(args, limit)
	rows, err := s.db.QueryContext(ctx, query, args...)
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

func (s *store) seedAgentPolicy(ctx context.Context, name string, p AgentPolicy) error {
	raw, err := json.Marshal(p.Tenants)
	if err != nil {
		return fmt.Errorf("encode agent policy %s: %w", name, err)
	}
	if _, err := s.db.ExecContext(ctx, `INSERT INTO agent_policies (agent, tenants, sign_in) VALUES (?, ?, ?) ON CONFLICT (agent) DO NOTHING`,
		name, string(raw), p.SignIn); err != nil {
		return fmt.Errorf("seed agent policy %s: %w", name, err)
	}
	return nil
}

func (s *store) putAgentPolicy(ctx context.Context, name string, p AgentPolicy) error {
	raw, err := json.Marshal(p.Tenants)
	if err != nil {
		return fmt.Errorf("encode agent policy %s: %w", name, err)
	}
	if _, err := s.db.ExecContext(ctx, `INSERT INTO agent_policies (agent, tenants, sign_in) VALUES (?, ?, ?) ON CONFLICT (agent) DO UPDATE SET tenants = excluded.tenants, sign_in = excluded.sign_in`,
		name, string(raw), p.SignIn); err != nil {
		return fmt.Errorf("put agent policy %s: %w", name, err)
	}
	return nil
}

func (s *store) agentPolicies(ctx context.Context) (map[string]AgentPolicy, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT agent, tenants, sign_in FROM agent_policies`)
	if err != nil {
		return nil, fmt.Errorf("list agent policies: %w", err)
	}
	defer rows.Close()
	out := map[string]AgentPolicy{}
	for rows.Next() {
		var name, scopeJSON string
		var signIn SignInMode
		if err := rows.Scan(&name, &scopeJSON, &signIn); err != nil {
			return nil, fmt.Errorf("scan agent policy: %w", err)
		}
		var scope TenantScope
		if err := json.Unmarshal([]byte(scopeJSON), &scope); err != nil {
			return nil, fmt.Errorf("agent policy %s scope: %w", name, err)
		}
		out[name] = AgentPolicy{Tenants: scope, SignIn: signIn}
	}
	return out, rows.Err()
}

func (s *store) agentOverrides(ctx context.Context, agentName string) ([]AgentOverride, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT tenant, enabled, sign_in FROM agent_overrides WHERE agent = ? ORDER BY tenant`, agentName)
	if err != nil {
		return nil, fmt.Errorf("list agent overrides %s: %w", agentName, err)
	}
	defer rows.Close()
	out := []AgentOverride{}
	for rows.Next() {
		var o AgentOverride
		var enabled sql.NullBool
		var signIn sql.NullString
		if err := rows.Scan(&o.Tenant, &enabled, &signIn); err != nil {
			return nil, fmt.Errorf("scan agent override: %w", err)
		}
		if enabled.Valid {
			v := enabled.Bool
			o.Enabled = &v
		}
		if signIn.Valid {
			o.SignIn = SignInMode(signIn.String)
		}
		out = append(out, o)
	}
	return out, rows.Err()
}

func (s *store) agentOverridesForTenant(ctx context.Context, id tenant.ID) (map[string]AgentOverride, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT agent, enabled, sign_in FROM agent_overrides WHERE tenant = ?`, id)
	if err != nil {
		return nil, fmt.Errorf("tenant agent overrides: %w", err)
	}
	defer rows.Close()
	out := map[string]AgentOverride{}
	for rows.Next() {
		var agentName string
		var enabled sql.NullBool
		var signIn sql.NullString
		if err := rows.Scan(&agentName, &enabled, &signIn); err != nil {
			return nil, fmt.Errorf("scan agent override: %w", err)
		}
		o := AgentOverride{Tenant: id}
		if enabled.Valid {
			v := enabled.Bool
			o.Enabled = &v
		}
		if signIn.Valid {
			o.SignIn = SignInMode(signIn.String)
		}
		out[agentName] = o
	}
	return out, rows.Err()
}

func (s *store) putAgentOverride(ctx context.Context, agentName string, o AgentOverride) error {
	var enabled sql.NullBool
	if o.Enabled != nil {
		enabled = sql.NullBool{Bool: *o.Enabled, Valid: true}
	}
	var signIn sql.NullString
	if o.SignIn != "" {
		signIn = sql.NullString{String: string(o.SignIn), Valid: true}
	}
	if _, err := s.db.ExecContext(ctx, `INSERT INTO agent_overrides (agent, tenant, enabled, sign_in) VALUES (?, ?, ?, ?) ON CONFLICT (agent, tenant) DO UPDATE SET enabled = excluded.enabled, sign_in = excluded.sign_in`,
		agentName, o.Tenant, enabled, signIn); err != nil {
		return fmt.Errorf("put agent override %s: %w", agentName, err)
	}
	return nil
}

func (s *store) deleteAgentOverride(ctx context.Context, agentName string, id tenant.ID) error {
	if _, err := s.db.ExecContext(ctx, `DELETE FROM agent_overrides WHERE agent = ? AND tenant = ?`, agentName, id); err != nil {
		return fmt.Errorf("delete agent override %s: %w", agentName, err)
	}
	return nil
}
