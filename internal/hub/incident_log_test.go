package hub

import (
	"encoding/json"
	"gpu-monitor/internal/model"
	"net/http/httptest"
	"testing"
	"time"
)

func TestGPUIncidentEpisodes(t *testing.T) {
	h := testHub(t)
	node(t, h, "n")
	base := time.Now().Add(-time.Minute).UnixMilli()
	send := func(seq int64, status string, temp *float64, health string) {
		t.Helper()
		s := sample("n", seq, base+seq*5000)
		g := &s.GPUs[0]
		g.Status = status
		g.Temperature = temp
		g.Fields = map[string]string{}
		if health != "" {
			g.Fields["health"] = health
		}
		if err := ingest(h.DB, s); err != nil {
			t.Fatal(err)
		}
	}
	send(1, "ok", model.Number(90), "reset_required")
	send(2, "ok", model.Number(92), "reset_required")
	send(2, "ok", model.Number(92), "reset_required")
	send(4, "ok", nil, "")
	send(3, "ok", model.Number(45), "")
	var count, open int
	check := func(want, ongoing int) {
		t.Helper()
		if err := h.DB.QueryRow("select count(*),count(*) filter(where ended is null) from gpu_incidents").Scan(&count, &open); err != nil || count != want || open != ongoing {
			t.Fatalf("got %d/%d %v", count, open, err)
		}
	}
	check(2, 1)
	send(5, "ok", model.Number(55), "")
	check(2, 0)
	send(6, "ok", model.Number(87), "")
	check(3, 1)
	w := httptest.NewRecorder()
	h.incidentLog(w, httptest.NewRequest("GET", "/incidents?node=n&active=1", nil))
	var result struct {
		Entries []struct {
			Reason string
			Prior  bool
			Opened int64
		}
	}
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil || len(result.Entries) != 1 || result.Entries[0].Reason != "high_temperature" || result.Entries[0].Prior || result.Entries[0].Opened != base+30000 {
		t.Fatal(w.Body.String(), err)
	}
}
