package metrics

import (
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"sync"
)

type kind string

const (
	counter kind = "counter"
	gauge   kind = "gauge"
)

type family struct {
	name, help string
	kind       kind
	labels     []string
	values     map[string]float64
}

type Registry struct {
	mu       sync.Mutex
	families []*family
}

type Vec struct {
	r *Registry
	f *family
}

func (r *Registry) add(name, help string, k kind, labels []string) Vec {
	r.mu.Lock()
	defer r.mu.Unlock()
	f := &family{name: name, help: help, kind: k, labels: labels, values: map[string]float64{}}
	r.families = append(r.families, f)
	return Vec{r: r, f: f}
}

func (r *Registry) Counter(name, help string, labels ...string) Vec {
	return r.add(name, help, counter, labels)
}

func (r *Registry) Gauge(name, help string, labels ...string) Vec {
	return r.add(name, help, gauge, labels)
}

func (v Vec) key(values []string) string {
	if len(values) != len(v.f.labels) {
		return ""
	}
	parts := make([]string, len(values))
	for i, val := range values {
		parts[i] = fmt.Sprintf(`%s=%q`, v.f.labels[i], val)
	}
	return strings.Join(parts, ",")
}

func (v Vec) Add(delta float64, labels ...string) {
	v.r.mu.Lock()
	defer v.r.mu.Unlock()
	v.f.values[v.key(labels)] += delta
}

func (v Vec) Set(value float64, labels ...string) {
	v.r.mu.Lock()
	defer v.r.mu.Unlock()
	v.f.values[v.key(labels)] = value
}

func (v Vec) Reset() {
	v.r.mu.Lock()
	defer v.r.mu.Unlock()
	clear(v.f.values)
}

func (r *Registry) WriteTo(w io.Writer) (int64, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	var b strings.Builder
	for _, f := range r.families {
		fmt.Fprintf(&b, "# HELP %s %s\n# TYPE %s %s\n", f.name, f.help, f.name, f.kind)
		keys := make([]string, 0, len(f.values))
		for k := range f.values {
			keys = append(keys, k)
		}
		slices.Sort(keys)
		for _, k := range keys {
			if k == "" {
				fmt.Fprintf(&b, "%s %g\n", f.name, f.values[k])
				continue
			}
			fmt.Fprintf(&b, "%s{%s} %g\n", f.name, k, f.values[k])
		}
	}
	n, err := io.WriteString(w, b.String())
	return int64(n), err
}

func (r *Registry) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain; version=0.0.4")
		_, _ = r.WriteTo(w)
	})
}
