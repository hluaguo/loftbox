package loftd

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"strings"
	"sync"
	"time"
	_ "time/tzdata"

	"loftbox/internal/shared/confined"
	"loftbox/internal/shared/httpx"
	"loftbox/internal/shared/secret"
)

type ReminderOccurrence struct {
	DueAt     time.Time `json:"dueAt"`
	HandledAt time.Time `json:"handledAt"`
}

type Routine struct {
	ID          string               `json:"id"`
	Name        string               `json:"name"`
	Instruction string               `json:"instruction"`
	Cadence     string               `json:"cadence"`
	Zone        string               `json:"zone"`
	Start       time.Time            `json:"start"`
	Next        *time.Time           `json:"next,omitempty"`
	LastHandled *time.Time           `json:"lastHandled,omitempty"`
	History     []ReminderOccurrence `json:"history,omitempty"`
	Paused      bool                 `json:"paused"`
}

type RoutineStore struct {
	mu   sync.Mutex
	root *confined.Root
}

func NewRoutineStore(root *confined.Root) *RoutineStore { return &RoutineStore{root: root} }

func (s *RoutineStore) read() ([]Routine, error) {
	f, err := s.root.Open("routines.json")
	if errors.Is(err, fs.ErrNotExist) {
		return []Routine{}, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var rows []Routine
	if err := json.NewDecoder(f).Decode(&rows); err != nil {
		return nil, fmt.Errorf("decode routines: %w", err)
	}
	return rows, nil
}

func (s *RoutineStore) write(rows []Routine) error {
	f, err := s.root.Create("routines.json.tmp", 0o600)
	if err != nil {
		return err
	}
	err = json.NewEncoder(f).Encode(rows)
	if err == nil {
		err = f.Sync()
	}
	cerr := f.Close()
	if err != nil {
		return fmt.Errorf("save routines: %w", err)
	}
	if cerr != nil {
		return fmt.Errorf("close routines: %w", cerr)
	}
	return s.root.Rename("routines.json.tmp", "routines.json")
}

func nextReminder(r Routine, after time.Time) *time.Time {
	loc, err := time.LoadLocation(r.Zone)
	if err != nil {
		return nil
	}
	start := r.Start.In(loc)
	if start.After(after) {
		return &start
	}
	if r.Cadence == "once" {
		return nil
	}
	days := 1
	if r.Cadence == "weekly" {
		days = 7
	}
	local := after.In(loc)
	day := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, time.UTC)
	anchor := time.Date(start.Year(), start.Month(), start.Day(), 0, 0, 0, 0, time.UTC)
	elapsed := int(day.Sub(anchor).Hours() / 24)
	offset := max(0, elapsed/days) * days
	next := start.AddDate(0, 0, offset)
	if !next.After(after) {
		next = start.AddDate(0, 0, offset+days)
	}
	return &next
}

func validateRoutine(r Routine) error {
	if strings.TrimSpace(r.Name) == "" || len(r.Name) > 160 || strings.TrimSpace(r.Instruction) == "" || len(r.Instruction) > 16384 {
		return errors.New("enter a name and instructions within the length limits")
	}
	if r.Cadence != "once" && r.Cadence != "daily" && r.Cadence != "weekly" {
		return errors.New("choose once, daily or weekly")
	}
	if r.Start.IsZero() || r.Start.Year() < 2000 || r.Start.Year() > 2100 {
		return errors.New("choose a valid start date")
	}
	if _, err := time.LoadLocation(r.Zone); err != nil || r.Zone == "Local" || r.Zone == "" {
		return errors.New("choose a valid time zone")
	}
	return nil
}

func (s *Server) routines(w http.ResponseWriter, r *http.Request) {
	store := s.cfg.Routines
	store.mu.Lock()
	defer store.mu.Unlock()
	rows, err := store.read()
	if err != nil {
		httpx.Error(w, 500, "Couldn't load routines")
		return
	}
	if r.Method == http.MethodGet {
		httpx.WriteJSON(w, 200, rows)
		return
	}
	now := s.cfg.Clock.Now()
	id := r.PathValue("id")
	index := -1
	for i, row := range rows {
		if row.ID == id {
			index = i
			break
		}
	}
	if id != "" && index < 0 {
		httpx.Error(w, 404, "Routine not found")
		return
	}
	switch r.Method {
	case http.MethodPost:
		if len(rows) >= 200 {
			httpx.Error(w, 400, "Routine limit reached")
			return
		}
		var row Routine
		if err := httpx.DecodeJSON(r.Body, &row, 32768); err != nil {
			httpx.Error(w, 400, "Invalid routine")
			return
		}
		if err := validateRoutine(row); err != nil {
			httpx.Error(w, 400, err.Error())
			return
		}
		token, err := secret.Generate(16)
		if err != nil {
			httpx.Error(w, 500, "Couldn't create routine")
			return
		}
		row.ID = token.Hash()
		row.Paused = false
		row.LastHandled = nil
		row.History = nil
		row.Next = &row.Start
		rows = append(rows, row)
	case http.MethodPut:
		var row Routine
		if err := httpx.DecodeJSON(r.Body, &row, 32768); err != nil {
			httpx.Error(w, 400, "Invalid routine")
			return
		}
		if err := validateRoutine(row); err != nil {
			httpx.Error(w, 400, err.Error())
			return
		}
		old := rows[index]
		row.ID = old.ID
		row.Paused = old.Paused
		row.LastHandled = old.LastHandled
		row.History = old.History
		row.Next = old.Next
		if !row.Start.Equal(old.Start) || row.Zone != old.Zone || row.Cadence != old.Cadence {
			row.Next = &row.Start

		}
		rows[index] = row
	case http.MethodPatch:
		var action struct {
			Action string `json:"action"`
		}
		if err := httpx.DecodeJSON(r.Body, &action, 4096); err != nil {
			httpx.Error(w, 400, "Invalid action")
			return
		}
		row := &rows[index]
		switch action.Action {
		case "pause":
			row.Paused = true
		case "resume":
			row.Paused = false
		case "handled":
			if row.Paused || row.Next == nil || row.Next.After(now) {
				httpx.Error(w, 409, "No due reminder")
				return
			}
			row.LastHandled = &now
			row.History = append([]ReminderOccurrence{{DueAt: *row.Next, HandledAt: now}}, row.History...)
			if len(row.History) > 30 {
				row.History = row.History[:30]
			}
			row.Next = nextReminder(*row, now)
		default:
			httpx.Error(w, 400, "Unknown action")
			return
		}
	case http.MethodDelete:
		rows = append(rows[:index], rows[index+1:]...)
	}
	if err := store.write(rows); err != nil {
		httpx.Error(w, 500, "Couldn't save routines")
		return
	}
	httpx.WriteJSON(w, 200, rows)
}
