package metrics_test

import (
	"strings"
	"testing"

	"loftbox/internal/shared/metrics"
)

func TestExposition(t *testing.T) {
	var r metrics.Registry
	req := r.Counter("loftbox_requests_total", "Requests.", "model", "status")
	slots := r.Gauge("loftbox_slots_busy", "Busy slots.")
	req.Add(1, "gpt", "200")
	req.Add(2, "gpt", "200")
	req.Add(1, `we"ird`, "500")
	slots.Set(3)
	var b strings.Builder
	if _, err := r.WriteTo(&b); err != nil {
		t.Fatal(err)
	}
	want := `# HELP loftbox_requests_total Requests.
# TYPE loftbox_requests_total counter
loftbox_requests_total{model="gpt",status="200"} 3
loftbox_requests_total{model="we\"ird",status="500"} 1
# HELP loftbox_slots_busy Busy slots.
# TYPE loftbox_slots_busy gauge
loftbox_slots_busy 3
`
	if b.String() != want {
		t.Fatalf("got\n%s\nwant\n%s", b.String(), want)
	}
}
