package hub

import (
	"encoding/csv"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestGroupUsersByNodeUID(t *testing.T) {
	rows := []statRow{
		{Node: "n1", UUID: "a", UserID: "1", User: "alice", Occupied: 2, OccupancyValid: 1800, Expected: 3600},
		{Node: "n1", UUID: "b", UserID: "1", User: "alice", Occupied: 3, OccupancyValid: 3600, Expected: 3600},
		{Node: "n2", UUID: "c", UserID: "1", User: "alice", Occupied: 1, OccupancyValid: 3600, Expected: 3600},
		{Node: "n1", UUID: "a", Occupied: 50},
	}
	got := groupUserStats(rows)
	if len(got) != 2 || got[0].Hours != 5 || got[0].Cards != 2 || got[0].Coverage != .75 || len(got[0].Details) != 2 || got[1].Node != "n2" {
		t.Fatalf("unexpected groups: %+v", got)
	}
}

func TestUserStatsViewAndExport(t *testing.T) {
	h := testHub(t)
	node(t, h, "n1")
	at := time.Now().Add(-time.Minute).Truncate(time.Minute).UnixMilli()
	for i := int64(0); i < 3; i++ {
		if err := ingest(h.DB, sample("n1", i+1, at+i*5000)); err != nil {
			t.Fatal(err)
		}
	}
	cookie, _ := login(t, h, "viewer")
	w := request(h, "GET", "/stats?view=users&user=alice", nil, cookie, "", "")
	var result struct {
		Users []userStat `json:"users"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if len(result.Users) != 1 || result.Users[0].User != "alice" || result.Users[0].Cards != 1 {
		t.Fatal(w.Body.String())
	}
	// 两个同用户进程不能重复累计；三个样本仅覆盖两个五秒区间。
	if result.Users[0].Hours != 10.0/3600 {
		t.Fatal(result.Users[0].Hours)
	}
	csv := request(h, "GET", "/export?view=users&user=alice", nil, cookie, "", "").Body.String()
	missingAlice := !strings.Contains(csv, "alice")
	unexpectedBob := strings.Contains(csv, "bob")
	unexpectedLegacyColumn := strings.Contains(csv, "weighted_hours")
	missingCardCount := !strings.Contains(csv, "使用卡数")
	if missingAlice || unexpectedBob || unexpectedLegacyColumn || missingCardCount {
		t.Fatal(csv)
	}
}

func TestUserExportReadableNodesAndSeparateAccounts(t *testing.T) {
	rows := []statRow{
		{Node: "n1", UUID: "a", UserID: "1", User: "alice", Occupied: 2, OccupancyValid: 1800, Expected: 3600},
		{Node: "n1", UUID: "b", UserID: "1", User: "alice", Occupied: 3, OccupancyValid: 3600, Expected: 3600},
		{Node: "n2", UUID: "c", UserID: "99", User: "alice", Occupied: 1, OccupancyValid: 3600, Expected: 3600},
		{Node: "n2", UUID: "c", UserID: "2", User: "bob", Occupied: 10},
		{Node: "n1", UUID: "a", Occupied: 50},
	}
	w := httptest.NewRecorder()
	writeUserStatsCSV(w, groupUserStats(rows), map[string]string{"n1": "A6000", "n2": "30902"}, 0, 3600000)
	records, err := csv.NewReader(strings.NewReader(strings.TrimPrefix(w.Body.String(), "\ufeff"))).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	if len(records) != 4 {
		t.Fatal(records)
	}
	a, b := records[1], records[2]
	if a[0] != "alice" || a[1] != "30902" || a[2] != "99" || a[3] != "1.000000" {
		t.Fatal(a)
	}
	if b[0] != "alice" || b[1] != "A6000" || b[3] != "5.000000" || b[4] != "2" || b[5] != "75.00" {
		t.Fatal(b)
	}
	if b[6] != "1970-01-01 08:00:00" || b[7] != "1970-01-01 09:00:00" || b[8] != "n1" || b[9] != "0" || b[10] != "3600000" {
		t.Fatal(b)
	}
	w = httptest.NewRecorder()
	writeUserStatsCSV(w, []userStat{{Node: "missing", User: "=bad", UID: "1"}, {Node: "n1", User: "z", UID: "2"}}, map[string]string{"n1": "=badnode"}, 0, 1)
	records, err = csv.NewReader(strings.NewReader(strings.TrimPrefix(w.Body.String(), "\ufeff"))).ReadAll()
	if err != nil || records[1][0] != "'=bad" || records[1][1] != "missing" || records[2][1] != "'=badnode" {
		t.Fatal(records, err)
	}
}
