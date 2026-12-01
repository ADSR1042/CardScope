package hub

import (
	"gpu-monitor/internal/model"
	"net/http"
	"time"
)

// clusterHistory averages only valid GPU-seconds, never treating missing data as idle.
// A single grouped query replaces one history request per GPU on the homepage.
func (h *Hub) clusterHistory(w http.ResponseWriter, r *http.Request) {
	const hour int64 = 3600000
	days, source, resolution := int64(1), int64(60000), int64(15*60000)
	switch r.URL.Query().Get("days") {
	case "", "1":
	case "7":
		days, source, resolution = 7, hour, hour
	case "30":
		days, source, resolution = 30, hour, 6*hour
	case "90":
		days, source, resolution = 90, hour, 12*hour
	case "365":
		days, source, resolution = 365, hour, 48*hour
	default:
		fail(w, 400, "不支持的趋势范围")
		return
	}
	to := time.Now().UnixMilli() / 60000 * 60000
	from := (to - days*24*hour) / source * source
	if days == 1 {
		from = from / resolution * resolution
	}
	rows, err := h.readers.QueryContext(r.Context(), `
		SELECT ? + ((bucket - ?) / ?) * ?, SUM(weighted), SUM(util_valid), SUM(occupied), SUM(occupancy_valid)
		FROM rollups
		WHERE res = ? AND user_id = '' AND bucket >= ? AND bucket < ?
		AND node IN (SELECT id FROM nodes)
		GROUP BY 1 ORDER BY 1
	`, from, from, resolution, resolution, source, from, to)
	if err != nil {
		fail(w, 500, "集群趋势查询失败")
		return
	}
	defer rows.Close()
	type point struct {
		At        int64    `json:"at"`
		Util      *float64 `json:"util"`
		Occupancy *float64 `json:"occupancy"`
	}
	values := map[int64]point{}
	for rows.Next() {
		var at int64
		var weighted, valid, occupied, occupancyValid float64
		if err = rows.Scan(&at, &weighted, &valid, &occupied, &occupancyValid); err != nil {
			fail(w, 500, "集群趋势查询失败")
			return
		}
		p := point{At: at}
		if valid > 0 {
			p.Util = model.Number(weighted / valid * 100)
		}
		if occupancyValid > 0 {
			p.Occupancy = model.Number(occupied / occupancyValid * 100)
		}
		values[at] = p
	}
	if rows.Err() != nil {
		fail(w, 500, "集群趋势查询失败")
		return
	}
	points := []point{}
	for at := from; at < to; at += resolution {
		p := values[at]
		p.At = at
		points = append(points, p)
	}
	respond(w, 200, map[string]any{"from": from, "to": to, "resolution": resolution, "points": points})
}
