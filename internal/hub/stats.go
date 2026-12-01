package hub

import (
	"encoding/csv"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// Aggregate the selected time range once, then join the small result to GPU metadata.
// MATERIALIZED prevents SQLite from repeating the time-range scan for each GPU.
const statsQuery = `WITH totals AS MATERIALIZED (
 SELECT r.node,r.uuid,r.user_id,MAX(r.user_name) AS user_name,
 SUM(r.occupied) AS occupied,SUM(r.weighted) AS weighted,
 SUM(r.occupancy_valid) AS occupancy_valid,SUM(r.util_valid) AS util_valid,
 SUM(r.attribution_valid) AS attribution_valid
 FROM rollups r INDEXED BY rollups_stats_covering
 WHERE r.res=?1 AND r.bucket>=?2 AND r.bucket<?3
 AND (?4='' OR r.node=?5)
 AND (?6='' OR (r.node,r.uuid) IN (SELECT node,uuid FROM gpus WHERE name=?7))
 GROUP BY r.node,r.uuid,r.user_id
)
SELECT g.node,g.uuid,g.name,COALESCE(r.user_id,''),COALESCE(r.user_name,''),
COALESCE(r.occupied,0),COALESCE(r.weighted,0),COALESCE(r.occupancy_valid,0),COALESCE(r.util_valid,0),g.first_seen,COALESCE(r.attribution_valid,0)
FROM gpus g LEFT JOIN totals r ON g.node=r.node AND g.uuid=r.uuid
WHERE (?4='' OR g.node=?5) AND (?6='' OR g.name=?7) AND g.first_seen<?8
ORDER BY g.node,g.uuid,r.user_id`

func safeCSV(s string) string {
	trimmed := strings.TrimLeft(s, " \t\r\n")
	startsWithFormula := strings.ContainsAny(trimmed[:min(1, len(trimmed))], "=+-@")
	startsWithControl := strings.HasPrefix(s, "\t") || strings.HasPrefix(s, "\r")
	if startsWithFormula || startsWithControl {
		return "'" + s
	}
	return s
}
func (h *Hub) stats(w http.ResponseWriter, r *http.Request, export bool) {
	from, to, res := queryRange(r)
	q := r.URL.Query()
	rows, e := h.readers.QueryContext(r.Context(), statsQuery, res, from, to, q.Get("node"), q.Get("node"), q.Get("model"), q.Get("model"), to)
	if e != nil {
		fail(w, 500, "查询失败")
		return
	}
	out := []statRow{}
	for rows.Next() {
		var s statRow
		var first int64
		e = rows.Scan(
			&s.Node,
			&s.UUID,
			&s.Model,
			&s.UserID,
			&s.User,
			&s.Occupied,
			&s.Weighted,
			&s.OccupancyValid,
			&s.UtilValid,
			&first,
			&s.AttributionValid,
		)
		if e != nil {
			rows.Close()
			fail(w, 500, "查询失败")
			return
		}
		s.Occupied = max(0, s.Occupied/3600)
		s.Weighted = max(0, s.Weighted/3600)
		s.Expected = max(0, float64(min(to, time.Now().UnixMilli())-max(from, first))/1000)
		if s.Expected > 0 {
			s.Coverage = min(1, max(0, s.OccupancyValid/s.Expected))
			s.UtilCoverage = min(1, max(0, s.UtilValid/s.Expected))
		}
		out = append(out, s)
	}
	rows.Close()
	if e = rows.Err(); e != nil {
		fail(w, 500, "查询失败")
		return
	}
	// 用户覆盖率取整张卡的“用户归属完整”时长，而非该用户恰好持卡的时长。
	// 未知进程会降低覆盖率，已知用户的持卡观测仍保留；不能把观测不完整误写成零占用。
	parent := map[string]statRow{}
	for _, s := range out {
		if s.UserID == "" {
			parent[s.Node+"/"+s.UUID] = s
		}
	}
	filtered := []statRow{}
	for _, s := range out {
		if s.UserID != "" {
			p := parent[s.Node+"/"+s.UUID]
			s.Coverage = 0
			if p.Expected > 0 {
				s.Coverage = min(1, max(0, p.AttributionValid/p.Expected))
			}
			s.OccupancyValid = p.AttributionValid
		}
		if user := q.Get("user"); user != "" && !strings.Contains(strings.ToLower(s.User+" "+s.UserID), strings.ToLower(user)) {
			continue
		}
		filtered = append(filtered, s)
	}
	if q.Get("view") == "users" {
		h.userStatsResponse(w, r, filtered, parent, export, from, to)
		return
	}
	if export {
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		w.Header().Set("Content-Disposition", `attachment; filename="gpu-hours.csv"`)
		w.Write([]byte{0xEF, 0xBB, 0xBF})
		c := csv.NewWriter(w)
		c.Write([]string{
			"node",
			"gpu_uuid",
			"model",
			"user_id",
			"user",
			"occupied_hours",
			"weighted_hours",
			"occupancy_coverage",
			"utilization_coverage",
			"from_ms",
			"to_ms",
		})
		for _, s := range filtered {
			weighted, uc := fmt.Sprintf("%.6f", s.Weighted), fmt.Sprintf("%.4f", s.UtilCoverage)
			if s.UserID != "" {
				weighted = ""
				uc = ""
			}
			c.Write([]string{
				safeCSV(s.Node),
				safeCSV(s.UUID),
				safeCSV(s.Model),
				safeCSV(s.UserID),
				safeCSV(s.User),
				fmt.Sprintf("%.6f", s.Occupied),
				weighted,
				fmt.Sprintf("%.4f", s.Coverage),
				uc,
				strconv.FormatInt(from, 10),
				strconv.FormatInt(to, 10),
			})
		}
		c.Flush()
		return
	}
	respond(w, 200, map[string]any{"from": from, "to": to, "resolution": res, "rows": filtered})
}
