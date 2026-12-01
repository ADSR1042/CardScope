package hub

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"testing"
	"time"
)

func TestTimelineMetricsPartialBucketBudget(t *testing.T) {
	h := testHub(t)
	// An active query ends within a source minute, not necessarily on its boundary.
	for _, res := range []int64{60000, 3600000} {
		for _, extra := range []int64{0, 1, res - 1, res} {
			from := int64(100000000)
			to := from + 240*6*res + extra
			cards := []timelineGPU{{Node: "empty", UUID: "gpu"}}
			if e := h.timelineMetrics(context.Background(), cards, map[[2]string]int{{"empty", "gpu"}: 0}, from, to, res, nil, ""); e != nil {
				t.Fatal(e)
			}
			r := cards[0].Resources
			if len(r.Points) > 240 || r.Points[len(r.Points)-1].At >= to || r.Points[len(r.Points)-1].At+r.Step < to {
				t.Fatalf("res=%d extra=%d step=%d count=%d", res, extra, r.Step, len(r.Points))
			}
		}
	}
}

func TestTimelineMetricsWeightedMissingAndCapacity(t *testing.T) {
	h := testHub(t)
	node(t, h, "metrics-a")
	node(t, h, "metrics-b")
	at := time.Now().Add(-24*time.Hour).UnixMilli() / 60000 * 60000
	for _, uuid := range []string{"gpu", "unknown"} {
		if _, e := h.DB.Exec("INSERT INTO gpus VALUES(?,?,?,?,?)", "metrics-a", uuid, "test", at, at); e != nil {
			t.Fatal(e)
		}
	}
	if _, e := h.DB.Exec(`UPDATE nodes SET snapshot=? WHERE id=?`, `{"gpus":[{"uuid":"gpu","memory_total":1000}]}`, "metrics-a"); e != nil {
		t.Fatal(e)
	}
	// 24h combines six source minutes. Unequal coverage must weight by seconds.
	for _, v := range []struct {
		uuid, uid                         string
		offset                            int64
		weighted, valid, mem, mv, occ, ov float64
	}{
		{"gpu", "", 0, 30, 60, 30000, 60, 60, 60},
		{"gpu", "", 60000, 0, 30, 24000, 30, 0, 30},
		{"gpu", "", 720000, 0, 60, 0, 60, 0, 60},
		{"gpu", "alice", 0, 60, 60, 60000, 60, 60, 60}, // must never count per-user rows
		{"unknown", "", 0, 0, 0, 42000, 60, 0, 0},      // bytes available; capacity and compute unknown
	} {
		if _, e := h.DB.Exec(upsertRollup, "metrics-a", v.uuid, "test", v.uid, v.uid, 60000, at+v.offset, v.occ, v.weighted, v.ov, v.valid, v.mem, v.mv, 0); e != nil {
			t.Fatal(e)
		}
	}
	cookie, _ := login(t, h, "viewer")
	url := fmt.Sprintf("/timeline?from=%d&to=%d&metrics=1&node=metrics-a", at, at+86400000)
	if w := request(h, "GET", url, nil, "", "", ""); w.Code != 401 {
		t.Fatal(w.Code)
	}
	w := request(h, "GET", url, nil, cookie, "", "")
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	var result struct {
		GPUs []timelineGPU `json:"gpus"`
	}
	if e := json.Unmarshal(w.Body.Bytes(), &result); e != nil {
		t.Fatal(e)
	}
	if len(result.GPUs) != 2 {
		t.Fatal("node filter", len(result.GPUs))
	}
	r := result.GPUs[0].Resources
	if r == nil || r.Step != 360000 || len(r.Points) != 240 {
		t.Fatalf("point budget: %+v", r)
	}
	assertNear := func(got *float64, want float64) {
		t.Helper()
		if got == nil || math.Abs(*got-want) > .00001 {
			t.Fatalf("got %v, want %v", got, want)
		}
	}
	assertNear(r.Points[0].Util, 100.0/3)
	assertNear(r.Points[0].MemoryPercent, 60)
	assertNear(r.Points[0].Occupancy, 200.0/3)
	if r.Points[0].MemoryCoverage != .25 {
		t.Fatal("coverage", r.Points[0])
	}
	if r.Points[1].Util != nil || r.Points[1].Memory != nil || r.Points[1].Occupancy != nil {
		t.Fatal("gap must stay unknown")
	}
	assertNear(r.Points[2].Util, 0)
	assertNear(r.Points[2].MemoryPercent, 0)
	assertNear(r.Points[2].Occupancy, 0)
	assertNear(r.Summary.Util, 20)
	assertNear(r.Summary.MemoryPercent, 36)
	assertNear(r.Summary.Occupancy, 40)
	unknown := result.GPUs[1].Resources.Points[0]
	assertNear(unknown.Memory, 700)
	if unknown.MemoryPercent != nil || unknown.Util != nil {
		t.Fatal("unknown capacity/compute", unknown)
	}
	w = request(h, "GET", url+"&node=metrics-b", nil, cookie, "", "")
	if w.Code != 200 {
		t.Fatal(w.Code)
	}
	w = request(h, "GET", fmt.Sprintf("/timeline?from=%d&to=%d&node=metrics-b&metrics=1", at, at+60000), nil, cookie, "", "")
	if e := json.Unmarshal(w.Body.Bytes(), &result); e != nil || len(result.GPUs) != 0 {
		t.Fatal("filter leaked", w.Body.String())
	}
}

func TestTimelineMetricsHourlyAndPartialEnd(t *testing.T) {
	h := testHub(t)
	node(t, h, "hourly")
	at := time.Now().Add(-100*time.Hour).UnixMilli() / 3600000 * 3600000
	if _, e := h.DB.Exec("INSERT INTO gpus VALUES(?,?,?,?,?)", "hourly", "gpu", "test", at, at); e != nil {
		t.Fatal(e)
	}
	if _, e := h.DB.Exec(upsertRollup, "hourly", "gpu", "test", "", "", 3600000, at, 1800, 900, 1800, 1800, 0, 0, 0); e != nil {
		t.Fatal(e)
	}
	cookie, _ := login(t, h, "viewer")
	w := request(h, "GET", fmt.Sprintf("/timeline?from=%d&to=%d&metrics=1", at, at+72*3600000), nil, cookie, "", "")
	var result struct {
		GPUs []timelineGPU `json:"gpus"`
	}
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if e := json.Unmarshal(w.Body.Bytes(), &result); e != nil {
		t.Fatal(e)
	}
	r := result.GPUs[0].Resources
	if r.Step != 3600000 || len(r.Points) != 72 || r.Points[0].Util == nil || *r.Points[0].Util != 50 || r.Points[0].UtilCoverage != .5 {
		t.Fatalf("hourly: %+v", r)
	}
	// The final minute is shorter than a full source bucket: coverage uses actual range.
	now := time.Now().UnixMilli()
	start := now / 60000 * 60000
	sec := float64(now-start) / 1000
	p := (metricSums{utilValid: sec, weighted: sec / 2}).metric(start, sec, nil)
	if sec > 0 && (p.UtilCoverage != 1 || *p.Util != 50) {
		t.Fatal(p)
	}
}
