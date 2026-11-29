package gateway

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	_ "modernc.org/sqlite"

	"loftbox/internal/shared/tenant"
)

const schema = `
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
CREATE TABLE IF NOT EXISTS keys (
	tenant TEXT PRIMARY KEY,
	hash TEXT NOT NULL UNIQUE,
	allowed_models TEXT NOT NULL,
	allowed_hosted_tools TEXT NOT NULL DEFAULT '[]',
	budget_usd REAL NOT NULL,
	hourly_limit_usd REAL NOT NULL DEFAULT 0,
	spent_usd REAL NOT NULL DEFAULT 0,
	period_start INTEGER NOT NULL,
	rpm INTEGER NOT NULL,
	disabled INTEGER NOT NULL DEFAULT 0,
	created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS prices (
	model TEXT PRIMARY KEY,
	body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
	name TEXT PRIMARY KEY,
	value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS requests (
	id TEXT PRIMARY KEY,
	ts INTEGER NOT NULL,
	tenant TEXT NOT NULL,
	model TEXT NOT NULL,
	provider TEXT NOT NULL,
	tokens_in INTEGER NOT NULL,
	tokens_out INTEGER NOT NULL,
	tokens_cache_read INTEGER NOT NULL,
	tokens_cache_write INTEGER NOT NULL,
	cost_usd REAL NOT NULL,
	latency_ms INTEGER NOT NULL,
	status INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS requests_tenant_ts ON requests (tenant, ts);
CREATE INDEX IF NOT EXISTS requests_ts ON requests (ts);
`

var ErrNotFound = errors.New("not found")

type Key struct {
	Tenant             tenant.ID    `json:"tenant"`
	AllowedModels      []string     `json:"allowedModels"`
	AllowedHostedTools []HostedTool `json:"allowedHostedTools"`
	BudgetUSD          float64      `json:"budgetUsd"`
	HourlyLimitUSD     float64      `json:"hourlyLimitUsd"`
	SpentUSD           float64      `json:"spentUsd"`
	PeriodStart        time.Time    `json:"periodStart"`
	RPM                int          `json:"rpm"`
	Disabled           bool         `json:"disabled"`
	hash               string
}

func (k Key) allows(model string) bool {
	return slices.Contains(k.AllowedModels, model)
}

func (k Key) allowedToolSet(priced map[HostedTool]float64) map[HostedTool]bool {
	out := make(map[HostedTool]bool, len(k.AllowedHostedTools))
	for _, t := range k.AllowedHostedTools {
		if _, ok := priced[t]; ok && t.Valid() {
			out[t] = true
		}
	}
	return out
}

type Request struct {
	ID         string    `json:"id"`
	TS         time.Time `json:"ts"`
	Tenant     tenant.ID `json:"tenant"`
	Model      string    `json:"model"`
	Provider   string    `json:"provider"`
	TokensIn   int64     `json:"tokens_in"`
	TokensOut  int64     `json:"tokens_out"`
	CacheRead  int64     `json:"tokens_cache_read"`
	CacheWrite int64     `json:"tokens_cache_write"`
	CostUSD    float64   `json:"cost_usd"`
	LatencyMS  int64     `json:"latency_ms"`
	Status     int       `json:"status"`
}

type hourlyCharge struct {
	TS      time.Time
	CostUSD float64
}

type Store struct {
	db *sql.DB
}

func OpenStore(ctx context.Context, path string) (*Store, error) {
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, fmt.Errorf("open %s: %w", path, err)
	}
	db.SetMaxOpenConns(1)
	if _, err := db.ExecContext(ctx, schema); err != nil {
		db.Close()
		return nil, fmt.Errorf("migrate %s: %w", path, err)
	}
	if err := migrateKeys(ctx, db); err != nil {
		db.Close()
		return nil, fmt.Errorf("migrate %s: %w", path, err)
	}
	return &Store{db: db}, nil
}

func migrateKeys(ctx context.Context, db *sql.DB) error {
	rows, err := db.QueryContext(ctx, `PRAGMA table_info(keys)`)
	if err != nil {
		return fmt.Errorf("inspect keys table: %w", err)
	}
	cols := map[string]bool{}
	for rows.Next() {
		var cid int
		var name, colType string
		var notNull int
		var defVal sql.NullString
		var pk int
		if err := rows.Scan(&cid, &name, &colType, &notNull, &defVal, &pk); err != nil {
			rows.Close()
			return fmt.Errorf("scan keys column: %w", err)
		}
		cols[name] = true
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return fmt.Errorf("keys columns: %w", err)
	}
	rows.Close()
	if !cols["allowed_hosted_tools"] {
		if _, err := db.ExecContext(ctx, `ALTER TABLE keys ADD COLUMN allowed_hosted_tools TEXT NOT NULL DEFAULT '[]'`); err != nil {
			return fmt.Errorf("add allowed_hosted_tools: %w", err)
		}
	}
	if !cols["hourly_limit_usd"] {
		if _, err := db.ExecContext(ctx, `ALTER TABLE keys ADD COLUMN hourly_limit_usd REAL NOT NULL DEFAULT 0`); err != nil {
			return fmt.Errorf("add hourly_limit_usd: %w", err)
		}
	}
	return nil
}

func (s *Store) Close() error { return s.db.Close() }

const keyColumns = `tenant, hash, allowed_models, allowed_hosted_tools, budget_usd, hourly_limit_usd, spent_usd, period_start, rpm, disabled`

func scanKey(row interface{ Scan(...any) error }) (Key, error) {
	var k Key
	var models, tools string
	var period int64
	if err := row.Scan(&k.Tenant, &k.hash, &models, &tools, &k.BudgetUSD, &k.HourlyLimitUSD, &k.SpentUSD, &period, &k.RPM, &k.Disabled); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Key{}, ErrNotFound
		}
		return Key{}, fmt.Errorf("scan key: %w", err)
	}
	if err := json.Unmarshal([]byte(models), &k.AllowedModels); err != nil {
		return Key{}, fmt.Errorf("key %s allowed_models: %w", k.Tenant, err)
	}
	if err := json.Unmarshal([]byte(tools), &k.AllowedHostedTools); err != nil {
		return Key{}, fmt.Errorf("key %s allowed_hosted_tools: %w", k.Tenant, err)
	}
	if k.AllowedModels == nil {
		k.AllowedModels = []string{}
	}
	if k.AllowedHostedTools == nil {
		k.AllowedHostedTools = []HostedTool{}
	}
	k.PeriodStart = time.Unix(period, 0).UTC()
	return k, nil
}

func (s *Store) KeyByHash(ctx context.Context, hash string) (Key, error) {
	return scanKey(s.db.QueryRowContext(ctx, `SELECT `+keyColumns+` FROM keys WHERE hash = ?`, hash))
}

func (s *Store) Key(ctx context.Context, id tenant.ID) (Key, error) {
	return scanKey(s.db.QueryRowContext(ctx, `SELECT `+keyColumns+` FROM keys WHERE tenant = ?`, id))
}

func (s *Store) Keys(ctx context.Context) ([]Key, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+keyColumns+` FROM keys ORDER BY tenant`)
	if err != nil {
		return nil, fmt.Errorf("list keys: %w", err)
	}
	defer rows.Close()
	var out []Key
	for rows.Next() {
		k, err := scanKey(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, k)
	}
	return out, rows.Err()
}

func (s *Store) PutKey(ctx context.Context, k Key, hash string, now time.Time) error {
	models, err := json.Marshal(k.AllowedModels)
	if err != nil {
		return fmt.Errorf("encode models: %w", err)
	}
	hosted := k.AllowedHostedTools
	if hosted == nil {
		hosted = []HostedTool{}
	}
	tools, err := json.Marshal(hosted)
	if err != nil {
		return fmt.Errorf("encode hosted tools: %w", err)
	}
	_, err = s.db.ExecContext(ctx, `
		INSERT INTO keys (tenant, hash, allowed_models, allowed_hosted_tools, budget_usd, hourly_limit_usd, spent_usd, period_start, rpm, disabled, created)
		VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
		ON CONFLICT (tenant) DO UPDATE SET hash = excluded.hash`,
		k.Tenant, hash, string(models), string(tools), k.BudgetUSD, k.HourlyLimitUSD, k.PeriodStart.Unix(), k.RPM, k.Disabled, now.Unix())
	if err != nil {
		return fmt.Errorf("put key %s: %w", k.Tenant, err)
	}
	return nil
}

func (s *Store) UpdateKey(ctx context.Context, k Key, resetSpend bool) error {
	models, err := json.Marshal(k.AllowedModels)
	if err != nil {
		return fmt.Errorf("encode models: %w", err)
	}
	hosted := k.AllowedHostedTools
	if hosted == nil {
		hosted = []HostedTool{}
	}
	tools, err := json.Marshal(hosted)
	if err != nil {
		return fmt.Errorf("encode hosted tools: %w", err)
	}
	res, err := s.db.ExecContext(ctx, `UPDATE keys SET allowed_models = ?, allowed_hosted_tools = ?, budget_usd = ?, hourly_limit_usd = ?,
		spent_usd = CASE WHEN ? THEN 0 ELSE spent_usd END,
		period_start = CASE WHEN ? THEN MAX(period_start, ?) ELSE period_start END,
		rpm = ?, disabled = ? WHERE tenant = ?`,
		string(models), string(tools), k.BudgetUSD, k.HourlyLimitUSD, resetSpend, resetSpend, k.PeriodStart.Unix(), k.RPM, k.Disabled, k.Tenant)
	if err != nil {
		return fmt.Errorf("update key %s: %w", k.Tenant, err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Store) DeleteKey(ctx context.Context, id tenant.ID) error {
	if _, err := s.db.ExecContext(ctx, `DELETE FROM keys WHERE tenant = ?`, id); err != nil {
		return fmt.Errorf("delete key %s: %w", id, err)
	}
	return nil
}

func (s *Store) Record(ctx context.Context, r Request, periodStart time.Time) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin: %w", err)
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `INSERT INTO requests VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		r.ID, r.TS.UnixMilli(), r.Tenant, r.Model, r.Provider, r.TokensIn, r.TokensOut, r.CacheRead, r.CacheWrite, r.CostUSD, r.LatencyMS, r.Status); err != nil {
		return fmt.Errorf("insert request: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE keys SET
			spent_usd = CASE WHEN period_start < ? THEN ? ELSE spent_usd + ? END,
			period_start = MAX(period_start, ?)
		WHERE tenant = ?`, periodStart.Unix(), r.CostUSD, r.CostUSD, periodStart.Unix(), r.Tenant); err != nil {
		return fmt.Errorf("charge %s: %w", r.Tenant, err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit: %w", err)
	}
	return nil
}

func (s *Store) PruneRequests(ctx context.Context, before time.Time) (int64, error) {
	res, err := s.db.ExecContext(ctx, `DELETE FROM requests WHERE ts < ?`, before.UnixMilli())
	if err != nil {
		return 0, fmt.Errorf("prune requests before %s: %w", before.UTC().Format(time.RFC3339), err)
	}
	removed, err := res.RowsAffected()
	if err != nil {
		return 0, fmt.Errorf("prune requests: %w", err)
	}
	return removed, nil
}

func (s *Store) HourlyRequests(ctx context.Context, id tenant.ID, since time.Time) ([]hourlyCharge, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT ts, cost_usd FROM requests WHERE tenant = ? AND ts > ? ORDER BY ts ASC`, id, since.UnixMilli())
	if err != nil {
		return nil, fmt.Errorf("hourly requests: %w", err)
	}
	defer rows.Close()
	var out []hourlyCharge
	for rows.Next() {
		var ts int64
		var cost float64
		if err := rows.Scan(&ts, &cost); err != nil {
			return nil, fmt.Errorf("scan hourly request: %w", err)
		}
		out = append(out, hourlyCharge{TS: time.UnixMilli(ts).UTC(), CostUSD: cost})
	}
	return out, rows.Err()
}

func (s *Store) Requests(ctx context.Context, id tenant.ID, since time.Time, limit int) ([]Request, error) {
	query := `SELECT id, ts, tenant, model, provider, tokens_in, tokens_out, tokens_cache_read, tokens_cache_write, cost_usd, latency_ms, status FROM requests`
	args := []any{}
	switch {
	case id != "" && !since.IsZero():
		query += ` WHERE tenant = ? AND ts >= ?`
		args = append(args, id, since.UnixMilli())
	case id != "":
		query += ` WHERE tenant = ?`
		args = append(args, id)
	case !since.IsZero():
		query += ` WHERE ts >= ?`
		args = append(args, since.UnixMilli())
	}
	query += ` ORDER BY ts DESC, id LIMIT ?`
	args = append(args, limit)
	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list requests: %w", err)
	}
	defer rows.Close()
	var out []Request
	for rows.Next() {
		var r Request
		var ts int64
		if err := rows.Scan(&r.ID, &ts, &r.Tenant, &r.Model, &r.Provider, &r.TokensIn, &r.TokensOut, &r.CacheRead, &r.CacheWrite, &r.CostUSD, &r.LatencyMS, &r.Status); err != nil {
			return nil, fmt.Errorf("scan request: %w", err)
		}
		r.TS = time.UnixMilli(ts).UTC()
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *Store) Setting(ctx context.Context, name string, v any) (bool, error) {
	var raw string
	err := s.db.QueryRowContext(ctx, `SELECT value FROM settings WHERE name = ?`, name).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("setting %s: %w", name, err)
	}
	if err := json.Unmarshal([]byte(raw), v); err != nil {
		return false, fmt.Errorf("setting %s: %w", name, err)
	}
	return true, nil
}

func (s *Store) PutSetting(ctx context.Context, name string, v any, onlyIfMissing bool) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return fmt.Errorf("encode setting %s: %w", name, err)
	}
	stmt := `INSERT INTO settings (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value`
	if onlyIfMissing {
		stmt = `INSERT INTO settings (name, value) VALUES (?, ?) ON CONFLICT (name) DO NOTHING`
	}
	if _, err := s.db.ExecContext(ctx, stmt, name, string(raw)); err != nil {
		return fmt.Errorf("put setting %s: %w", name, err)
	}
	return nil
}

func (s *Store) PriceOverrides(ctx context.Context) ([]Model, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT body FROM prices ORDER BY model`)
	if err != nil {
		return nil, fmt.Errorf("list prices: %w", err)
	}
	defer rows.Close()
	var out []Model
	for rows.Next() {
		var raw string
		if err := rows.Scan(&raw); err != nil {
			return nil, fmt.Errorf("scan price: %w", err)
		}
		var m Model
		if err := json.Unmarshal([]byte(raw), &m); err != nil {
			return nil, fmt.Errorf("decode price: %w", err)
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

func (s *Store) PutPrice(ctx context.Context, m Model) error {
	raw, err := json.Marshal(m)
	if err != nil {
		return fmt.Errorf("encode price: %w", err)
	}
	if _, err := s.db.ExecContext(ctx, `INSERT INTO prices (model, body) VALUES (?, ?) ON CONFLICT (model) DO UPDATE SET body = excluded.body`, m.ID, string(raw)); err != nil {
		return fmt.Errorf("put price %s: %w", m.ID, err)
	}
	return nil
}

func (s *Store) DeletePrice(ctx context.Context, model string, retire bool) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin price removal: %w", err)
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `DELETE FROM prices WHERE model = ?`, model); err != nil {
		return fmt.Errorf("delete price %s: %w", model, err)
	}
	if retire {
		if _, err := tx.ExecContext(ctx, `UPDATE keys SET allowed_models = (SELECT json_group_array(value) FROM json_each(allowed_models) WHERE value <> ?) WHERE ? IN (SELECT value FROM json_each(allowed_models))`, model, model); err != nil {
			return fmt.Errorf("retire model %s: %w", model, err)
		}
		if err := updateDefaults(ctx, tx, func(d *Defaults) {
			d.Models = slices.DeleteFunc(d.Models, func(id string) bool { return id == model })
		}); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit price removal: %w", err)
	}
	return nil
}

func (s *Store) DeleteHostedToolPrice(ctx context.Context, tool HostedTool, prices map[HostedTool]float64) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin hosted tool price removal: %w", err)
	}
	defer tx.Rollback()
	if err := writeSetting(ctx, tx, settingToolPrices, prices); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE keys SET allowed_hosted_tools = (SELECT json_group_array(value) FROM json_each(allowed_hosted_tools) WHERE value <> ?) WHERE ? IN (SELECT value FROM json_each(allowed_hosted_tools))`, tool, tool); err != nil {
		return fmt.Errorf("retire hosted tool %s: %w", tool, err)
	}
	if err := updateDefaults(ctx, tx, func(d *Defaults) {
		d.AllowedHostedTools = slices.DeleteFunc(d.AllowedHostedTools, func(t HostedTool) bool { return t == tool })
	}); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit hosted tool price removal: %w", err)
	}
	return nil
}

func updateDefaults(ctx context.Context, tx *sql.Tx, change func(*Defaults)) error {
	var raw string
	if err := tx.QueryRowContext(ctx, `SELECT value FROM settings WHERE name = ?`, settingDefaults).Scan(&raw); err != nil {
		return fmt.Errorf("read defaults: %w", err)
	}
	var d Defaults
	if err := json.Unmarshal([]byte(raw), &d); err != nil {
		return fmt.Errorf("decode defaults: %w", err)
	}
	change(&d)
	return writeSetting(ctx, tx, settingDefaults, d)
}

func writeSetting(ctx context.Context, tx *sql.Tx, name string, value any) error {
	raw, err := json.Marshal(value)
	if err != nil {
		return fmt.Errorf("encode setting %s: %w", name, err)
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO settings (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value`, name, string(raw)); err != nil {
		return fmt.Errorf("write setting %s: %w", name, err)
	}
	return nil
}
