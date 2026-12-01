package hub

import (
	"encoding/json"
	"math"
	"testing"
	"time"
)

func TestClusterHistoryLongRanges(t *testing.T) {
	h := testHub(t)
	node(t, h, "n")
	cookie, _ := login(t, h, "viewer")
	at := time.Now().Add(-60*24*time.Hour).UnixMilli() / 3600000 * 3600000
	if _, err := h.DB.Exec(upsertRollup, "n", "g", "m", "", "", 3600000, at, 30, 15, 60, 60, 0, 0, 0); err != nil {
		t.Fatal(err)
	}
	for _, days := range []string{"7", "30", "90", "365"} {
		w := request(h, "GET", "/cluster/history?days="+days, nil, cookie, "", "")
		var data struct {
			Points []struct{ Util, Occupancy *float64 }
		}
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &data) != nil || len(data.Points) < 90 || len(data.Points) > 185 {
			t.Fatal(days, w.Code, len(data.Points))
		}
		found := false
		for _, p := range data.Points {
			if p.Util != nil {
				found = true
				if *p.Util != 25 || p.Occupancy == nil || *p.Occupancy != 50 {
					t.Fatal(days, p)
				}
			}
		}
		if found != (days == "90" || days == "365") {
			t.Fatal("historical bucket outside selected range", days)
		}
	}
	if w := request(h, "GET", "/cluster/history?days=9999", nil, cookie, "", ""); w.Code != 400 {
		t.Fatal(w.Code)
	}
}

func TestClusterHistoryWeightedAndGaps(t *testing.T) {
	h := testHub(t)
	node(t, h, "cluster-a")
	node(t, h, "cluster-b")
	bucket := time.Now().Add(-2*time.Hour).UnixMilli() / 900000 * 900000
	// Unequal coverage: (30 + 0) / (60 + 30) = 33.33%, not the 25% mean of means.
	for _, v := range []struct {
		node, gpu, user                           string
		at                                        int64
		weighted, valid, occupied, occupancyValid float64
	}{
		{"cluster-a", "g1", "", bucket, 30, 60, 0, 30},
		{"cluster-b", "g2", "", bucket, 0, 30, 60, 60},
		{"cluster-a", "g1", "user-1", bucket, 60, 60, 60, 60},
		{"deleted-node", "g3", "", bucket, 60, 60, 60, 60},
		{"cluster-a", "g1", "", bucket + 1800000, 0, 60, 0, 0},
		{"cluster-a", "g1", "", bucket + 2700000, 0, 0, 0, 60},
		{"cluster-a", "g1", "", bucket + 3600000, 0, 0, 60, 60},
	} {
		_, err := h.DB.Exec(upsertRollup, v.node, v.gpu, "test", v.user, "", 60000, v.at, v.occupied, v.weighted, v.occupancyValid, v.valid, 0, 0, 0)
		if err != nil {
			t.Fatal(err)
		}
	}
	if w := request(h, "GET", "/cluster/history", nil, "", "", ""); w.Code != 401 {
		t.Fatal("history must require session", w.Code)
	}
	cookie, _ := login(t, h, "viewer")
	w := request(h, "GET", "/cluster/history", nil, cookie, "", "")
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	var data struct {
		Points []struct {
			At        int64    `json:"at"`
			Util      *float64 `json:"util"`
			Occupancy *float64 `json:"occupancy"`
		} `json:"points"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &data); err != nil {
		t.Fatal(err)
	}
	if len(data.Points) < 96 || len(data.Points) > 97 {
		t.Fatal("unexpected bucket count", len(data.Points))
	}
	found := 0
	for _, p := range data.Points {
		switch p.At {
		case bucket:
			found++
			if p.Util == nil || math.Abs(*p.Util-100.0/3) > .001 {
				t.Fatal("incorrect weighted average", p.Util)
			}
			if p.Occupancy == nil || math.Abs(*p.Occupancy-200.0/3) > .001 {
				t.Fatal("incorrect occupancy weighted average", p.Occupancy)
			}
		case bucket + 900000:
			found++
			if p.Util != nil || p.Occupancy != nil {
				t.Fatal("missing bucket must be null")
			}
		case bucket + 1800000:
			found++
			if p.Util == nil || *p.Util != 0 || p.Occupancy != nil {
				t.Fatal("observed idle must be zero")
			}
		case bucket + 2700000:
			found++
			if p.Util != nil || p.Occupancy == nil || *p.Occupancy != 0 {
				t.Fatal("valid idle occupancy without utilization", p)
			}
		case bucket + 3600000:
			found++
			if p.Util != nil || p.Occupancy == nil || *p.Occupancy != 100 {
				t.Fatal("fully occupied without utilization", p)
			}
		}
	}
	if found != 5 {
		t.Fatal("missing expected time buckets")
	}
}
