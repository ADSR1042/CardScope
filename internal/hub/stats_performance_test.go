package hub

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestStatisticsReadsDuringWrite(t *testing.T) {
	h := testHub(t)
	node(t, h, "n")
	at := time.Now().Add(-2 * time.Minute).Truncate(time.Minute).UnixMilli()
	for i := int64(0); i < 3; i++ {
		if err := ingest(h.DB, sample("n", i+1, at+i*5000)); err != nil {
			t.Fatal(err)
		}
	}
	cookie, _ := login(t, h, "viewer")
	path := fmt.Sprintf("/stats?view=users&from=%d&to=%d", at, at+60000)
	before := request(h, "GET", path, nil, cookie, "", "")
	tx, err := h.DB.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err = tx.Exec("UPDATE rollups SET occupied=occupied+3600 WHERE user_id!=''"); err != nil {
		t.Fatal(err)
	}
	// A held write transaction must not block authentication or statistics reads.
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	r := httptest.NewRequest("GET", "/api/v1"+path, nil).WithContext(ctx)
	r.Header.Set("Cookie", cookie)
	w := httptest.NewRecorder()
	h.Handler().ServeHTTP(w, r)
	if w.Code != 200 || w.Body.String() != before.Body.String() {
		t.Fatalf("read during write: %d %s", w.Code, w.Body.String())
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	after := request(h, "GET", path, nil, cookie, "", "")
	if after.Code != 200 || after.Body.String() == before.Body.String() {
		t.Fatal("committed statistics not immediately visible")
	}
}

func TestReadPoolConnectionSettings(t *testing.T) {
	h := testHub(t)
	if h.DB.Stats().MaxOpenConnections != 1 {
		t.Fatal("writes must use one connection")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	var conns []*sql.Conn
	defer func() {
		for _, c := range conns {
			c.Close()
		}
	}()
	for i := 0; i < 4; i++ {
		c, err := h.readers.Conn(ctx)
		if err != nil {
			t.Fatal(err)
		}
		conns = append(conns, c)
		for pragma, want := range map[string]int{"busy_timeout": 5000, "foreign_keys": 1, "query_only": 1} {
			var got int
			if err = c.QueryRowContext(ctx, "PRAGMA "+pragma).Scan(&got); err != nil || got != want {
				t.Fatalf("connection %d %s=%d: %v", i, pragma, got, err)
			}
		}
		var mode string
		if err = c.QueryRowContext(ctx, "PRAGMA journal_mode").Scan(&mode); err != nil || mode != "wal" {
			t.Fatalf("WAL: %s %v", mode, err)
		}
		if _, err = c.ExecContext(ctx, "DELETE FROM settings"); err == nil {
			t.Fatal("reader accepted a write")
		}
	}
}

func TestStatisticsConcurrentIngest(t *testing.T) {
	h := testHub(t)
	node(t, h, "n")
	at := time.Now().Add(-time.Hour).UnixMilli()
	cookie, _ := login(t, h, "viewer")
	done := make(chan error, 1)
	go func() {
		for i := int64(1); i <= 60; i++ {
			h.mu.Lock()
			err := ingest(h.DB, sample("n", i, at+i*5000))
			h.mu.Unlock()
			if err != nil {
				done <- err
				return
			}
		}
		done <- nil
	}()
	for i := 0; i < 20; i++ {
		w := request(h, "GET", "/stats?view=users", nil, cookie, "", "")
		if w.Code != 200 {
			t.Fatalf("read: %s", w.Body.String())
		}
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	var count int
	if err := h.DB.QueryRow("SELECT count(*) FROM samples").Scan(&count); err != nil || count != 60 {
		t.Fatalf("lost samples: %d %v", count, err)
	}
	h.mu.Lock()
	err := prune(h.DB)
	h.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
}

func TestStatisticsProductionScale(t *testing.T) {
	h, err := Open(filepath.Join(t.TempDir(), "scale.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer h.Close()
	now := time.Now().Truncate(time.Hour).UnixMilli()
	tx, err := h.DB.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	for g := 0; g < 56; g++ {
		nodeID := fmt.Sprintf("n%d", g/8)
		uuid := fmt.Sprintf("g%d", g)
		if _, err = tx.Exec("INSERT INTO gpus VALUES(?,?,?,?,?)", nodeID, uuid, "test", now-30*86400000, now); err != nil {
			t.Fatal(err)
		}
	}
	// 201,600 minute rows plus hourly aggregates: similar to the observed installation.
	_, err = tx.Exec(`WITH RECURSIVE buckets(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM buckets WHERE i<1199), users(uid) AS (VALUES(''),('1000'),('1001'))
 INSERT INTO rollups SELECT g.node,g.uuid,g.name,u.uid,CASE WHEN u.uid='' THEN '' ELSE 'alice' END,60000,?-i*60000,60,30,60,60,0,0,60 FROM gpus g CROSS JOIN buckets CROSS JOIN users u`, now-60000)
	if err != nil {
		t.Fatal(err)
	}
	_, err = tx.Exec(`INSERT INTO rollups SELECT node,uuid,model,user_id,MAX(user_name),3600000,bucket/3600000*3600000,SUM(occupied),SUM(weighted),SUM(occupancy_valid),SUM(util_valid),0,0,SUM(attribution_valid) FROM rollups GROUP BY node,uuid,user_id,bucket/3600000`)
	if err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	for _, days := range []int{1, 7, 30} {
		for _, filter := range []string{"", "&node=n0", "&model=test", "&user=1000", "&model=missing"} {
			path := fmt.Sprintf("/stats?view=users&from=%d&to=%d%s", now-int64(days)*86400000, now, filter)
			w := httptest.NewRecorder()
			r := httptest.NewRequest("GET", path, nil)
			start := time.Now()
			h.stats(w, r, false)
			t.Logf("%d days %s: %s", days, filter, time.Since(start))
			if w.Code != 200 {
				t.Fatal(w.Body.String())
			}
			var result struct {
				Users []userStat `json:"users"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
				t.Fatal(err)
			}
			var hours float64
			for _, u := range result.Users {
				hours += u.Hours
			}
			want := float64(56 * 2 * 20)
			if filter == "&node=n0" {
				want = 8 * 2 * 20
			}
			if filter == "&user=1000" {
				want = 56 * 20
			}
			if filter == "&model=missing" {
				want = 0
			}
			if hours != want {
				t.Fatalf("%s: hours=%v want=%v", path, hours, want)
			}
			csv := httptest.NewRecorder()
			h.stats(csv, r, true)
			if csv.Code != 200 || !strings.Contains(csv.Body.String(), "UID") {
				t.Fatal("CSV export failed")
			}
		}
	}
}
