package hub

import (
	"encoding/csv"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"time"
)

type userStat struct {
	Node     string    `json:"node"`
	UID      string    `json:"uid"`
	User     string    `json:"user"`
	Hours    float64   `json:"hours"`
	Cards    int       `json:"cards"`
	Coverage float64   `json:"coverage"`
	Details  []statRow `json:"details"`
}

// 汇总始终以节点和 UID 为身份；同名用户不会跨节点合并。
func groupUserStats(rows []statRow) []userStat {
	groups := map[string]*userStat{}
	for _, s := range rows {
		if s.UserID == "" {
			continue
		}
		key := s.Node + "/" + s.UserID
		g := groups[key]
		if g == nil {
			g = &userStat{Node: s.Node, UID: s.UserID, User: s.User, Details: []statRow{}}
			groups[key] = g
		}
		g.Hours += s.Occupied
		if s.Occupied > 0 {
			g.Cards++
		}
		g.Details = append(g.Details, s)
	}
	out := []userStat{}
	for _, g := range groups {
		var valid, expected float64
		for _, s := range g.Details {
			valid += s.OccupancyValid
			expected += s.Expected
		}
		if expected > 0 {
			g.Coverage = min(1, max(0, valid/expected))
		}
		out = append(out, *g)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Hours != out[j].Hours {
			return out[i].Hours > out[j].Hours
		}
		return out[i].Node+out[i].UID < out[j].Node+out[j].UID
	})
	return out
}

func (h *Hub) userStatsResponse(w http.ResponseWriter, r *http.Request, rows []statRow, parents map[string]statRow, export bool, from, to int64) {
	groups := groupUserStats(rows)
	if !export {
		incomplete := false
		for _, p := range parents {
			if p.Expected > 0 && p.AttributionValid/p.Expected < .99 {
				incomplete = true
			}
		}
		respond(w, 200, map[string]any{"users": groups, "incomplete": incomplete, "from": from, "to": to})
		return
	}
	names := map[string]string{}
	nodes, err := h.readers.QueryContext(r.Context(), "SELECT id,name FROM nodes")
	if err != nil {
		fail(w, 500, "查询节点名称失败")
		return
	}
	for nodes.Next() {
		var id, name string
		if err = nodes.Scan(&id, &name); err != nil {
			break
		}
		names[id] = name
	}
	readErr := nodes.Err()
	nodes.Close()
	if err != nil || readErr != nil {
		fail(w, 500, "查询节点名称失败")
		return
	}
	writeUserStatsCSV(w, groups, names, from, to)
}

func writeUserStatsCSV(w http.ResponseWriter, groups []userStat, names map[string]string, from, to int64) {
	nodeName := func(id string) string {
		if name := names[id]; name != "" {
			return name
		}
		return id
	}
	// Sort by username without merging identities across nodes or UIDs.
	sort.Slice(groups, func(i, j int) bool {
		a, b := groups[i], groups[j]
		if a.User != b.User {
			return a.User < b.User
		}
		if nodeName(a.Node) != nodeName(b.Node) {
			return nodeName(a.Node) < nodeName(b.Node)
		}
		if a.Node != b.Node {
			return a.Node < b.Node
		}
		return a.UID < b.UID
	})
	zone := time.FixedZone("UTC+08:00", 8*60*60)
	start := time.UnixMilli(from).In(zone).Format("2006-01-02 15:04:05")
	end := time.UnixMilli(to).In(zone).Format("2006-01-02 15:04:05")
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="user-gpu-hours.csv"`)
	w.Write([]byte{0xEF, 0xBB, 0xBF})
	c := csv.NewWriter(w)
	c.Write([]string{
		"用户",
		"节点名称",
		"UID",
		"占用 GPU 小时（GPU·h）",
		"使用卡数",
		"用户归属覆盖率（%）",
		"开始时间（UTC+08:00）",
		"结束时间（UTC+08:00）",
		"节点 ID",
		"开始时间（毫秒）",
		"结束时间（毫秒）",
	})
	for _, g := range groups {
		c.Write([]string{
			safeCSV(g.User),
			safeCSV(nodeName(g.Node)),
			safeCSV(g.UID),
			fmt.Sprintf("%.6f", g.Hours),
			strconv.Itoa(g.Cards),
			fmt.Sprintf("%.2f", g.Coverage*100),
			start,
			end,
			safeCSV(g.Node),
			strconv.FormatInt(from, 10),
			strconv.FormatInt(to, 10),
		})
	}
	c.Flush()
}
