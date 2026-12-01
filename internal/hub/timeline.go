package hub

import (
	"context"
	"net/http"
	"strconv"
	"strings"
	"time"
)

type timelineRun struct {
	UserID  string  `json:"user_id"`
	User    string  `json:"user"`
	From    int64   `json:"from"`
	To      int64   `json:"to"`
	Seconds float64 `json:"seconds"`
}
type timelineIncident struct {
	Reason string `json:"reason"`
	Opened int64  `json:"opened"`
	Ended  *int64 `json:"ended"`
	Prior  bool   `json:"prior"`
}
type timelineGPU struct {
	Incidents []timelineIncident `json:"incidents,omitempty"`
	Node      string             `json:"node"`
	NodeName  string             `json:"node_name"`
	UUID      string             `json:"uuid"`
	Model     string             `json:"model"`
	Runs      []timelineRun      `json:"runs"`
	Resources *timelineResources `json:"resources,omitempty"`
}

func (h *Hub) timelineIncidents(ctx context.Context, gpus []timelineGPU, positions map[[2]string]int, from, to int64, nodeArgs []any, nodeFilter string) error {
	args := append([]any{to, from}, nodeArgs...)
	rows, err := h.readers.QueryContext(ctx, "SELECT node,uuid,reason,opened,ended,prior FROM gpu_incidents WHERE opened < ? AND (ended IS NULL OR ended > ?)"+nodeFilter+" ORDER BY opened,id", args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var node, uuid string
		var episode timelineIncident
		if err := rows.Scan(&node, &uuid, &episode.Reason, &episode.Opened, &episode.Ended, &episode.Prior); err != nil {
			return err
		}
		if i, ok := positions[[2]string{node, uuid}]; ok {
			gpus[i].Incidents = append(gpus[i].Incidents, episode)
		}
	}
	return rows.Err()
}

// Consecutive occupied buckets are merged, never bridged across missing buckets.
// A run indicates observations within buckets, not exact process start/end times.
func appendTimelineRun(g *timelineGPU, uid, user string, at, res, to int64, seconds float64) {
	end := min(at+res, to)
	if seconds <= .001 || end <= at {
		return
	}
	if n := len(g.Runs); n > 0 {
		last := &g.Runs[n-1]
		if last.UserID == uid && last.User == user && last.To == at {
			last.To = end
			last.Seconds += seconds
			return
		}
	}
	g.Runs = append(g.Runs, timelineRun{uid, user, at, end, seconds})
}

func (h *Hub) timeline(w http.ResponseWriter, r *http.Request) {
	for _, key := range []string{"from", "to"} {
		if raw := r.URL.Query().Get(key); raw != "" {
			if v, e := strconv.ParseInt(raw, 10, 64); e != nil || v <= 0 {
				fail(w, 400, "时间范围无效")
				return
			}
		}
	}
	now := time.Now().UnixMilli()
	from, _ := strconv.ParseInt(r.URL.Query().Get("from"), 10, 64)
	to, _ := strconv.ParseInt(r.URL.Query().Get("to"), 10, 64)
	if to == 0 || to > now {
		to = now
	}
	if from == 0 {
		from = to - 86400000
	}
	if from >= to || to-from > 31*86400000 || from < now-500*86400000 {
		fail(w, 400, "请选择最近 500 天内、不超过 31 天的时间范围")
		return
	}
	res := int64(60000)
	if to-from > 2*86400000 || from < now-30*86400000 {
		res = 3600000
	}
	from = from / res * res
	to = min(now, (to+res-1)/res*res)
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	nodeIDs := r.URL.Query()["node"]
	if len(nodeIDs) > 64 {
		fail(w, 400, "选择的机器过多")
		return
	}
	nodeArgs := []any{}
	seen := map[string]bool{}
	for _, id := range nodeIDs {
		if id != "" && !seen[id] {
			nodeArgs = append(nodeArgs, id)
			seen[id] = true
		}
	}
	metaFilter, runFilter := "", ""
	if len(nodeArgs) > 0 {
		placeholders := strings.TrimSuffix(strings.Repeat("?,", len(nodeArgs)), ",")
		metaFilter = " AND g.node IN (" + placeholders + ")"
		runFilter = " AND node IN (" + placeholders + ")"
	}
	metaArgs := append([]any{to}, nodeArgs...)
	meta, e := h.readers.QueryContext(ctx, `SELECT g.node,n.name,g.uuid,g.name FROM gpus g JOIN nodes n ON n.id=g.node WHERE g.first_seen<?`+metaFilter+` ORDER BY n.name,g.uuid`, metaArgs...)
	if e != nil {
		fail(w, 500, "时间轴查询失败")
		return
	}
	gpus := []timelineGPU{}
	positions := map[[2]string]int{}
	for meta.Next() {
		var g timelineGPU
		g.Runs = []timelineRun{}
		if e = meta.Scan(&g.Node, &g.NodeName, &g.UUID, &g.Model); e != nil {
			break
		}
		positions[[2]string{g.Node, g.UUID}] = len(gpus)
		gpus = append(gpus, g)
	}
	if e == nil {
		e = meta.Err()
	}
	meta.Close()
	if e != nil {
		fail(w, 500, "时间轴查询失败")
		return
	}
	runArgs := append([]any{res, from, to}, nodeArgs...)
	rows, e := h.readers.QueryContext(ctx, `SELECT node,uuid,user_id,user_name,bucket,occupied
	 FROM rollups INDEXED BY rollups_stats_covering
	 WHERE res=? AND bucket>=? AND bucket<? AND user_id<>'' AND occupied>0.001`+runFilter+`
	 ORDER BY node,uuid,user_id,bucket LIMIT 400001`, runArgs...)
	if e != nil {
		fail(w, 500, "时间轴查询失败，请缩小时间范围后重试")
		return
	}
	defer rows.Close()
	count := 0
	for rows.Next() {
		count++
		if count > 400000 {
			fail(w, 422, "记录过多，请选择单台机器或缩小时间范围")
			return
		}
		var node, uuid, uid, user string
		var at int64
		var seconds float64
		if e = rows.Scan(&node, &uuid, &uid, &user, &at, &seconds); e != nil {
			fail(w, 500, "时间轴查询失败")
			return
		}
		if i, ok := positions[[2]string{node, uuid}]; ok {
			appendTimelineRun(&gpus[i], uid, user, at, res, to, seconds)
		}
	}
	if rows.Err() != nil {
		fail(w, 500, "时间轴查询失败，请缩小时间范围后重试")
		return
	}
	rows.Close()
	if r.URL.Query().Get("metrics") == "1" {
		if e := h.timelineIncidents(ctx, gpus, positions, from, to, nodeArgs, runFilter); e != nil {
			fail(w, 500, "异常时段查询失败")
			return
		}
		if e := h.timelineMetrics(ctx, gpus, positions, from, to, res, nodeArgs, runFilter); e != nil {
			fail(w, 500, "资源趋势查询失败，请缩小时间范围后重试")
			return
		}
	}
	runCount := 0
	for _, g := range gpus {
		runCount += len(g.Runs)
	}
	if runCount > 20000 {
		fail(w, 422, "时段过多，请选择单台机器或缩小时间范围")
		return
	}
	respond(w, 200, map[string]any{"from": from, "to": to, "resolution": res, "gpus": gpus})
}
