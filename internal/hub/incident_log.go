package hub

import (
	"database/sql"
	"gpu-monitor/internal/model"
	"net/http"
	"strconv"
)

// An episode spans consecutive observations of one reason on one UUID.
// Changing GPU indices or restarting an agent does not start a new episode.
func logReasons(g model.GPU) map[string]bool {
	reasons := map[string]bool{}
	if g.Status != "" && g.Status != "ok" {
		reasons[g.Status] = true
	}
	if g.Status == "not_detected" {
		return reasons
	}
	if h := g.Fields["health"]; h != "" {
		reasons[h] = true
	}
	for _, v := range g.Fields {
		switch v {
		case "gpu_lost", "uncorrectable_ecc", "reset_required":
			reasons[v] = true
		}
	}
	if g.ECC != nil && *g.ECC > 0 {
		reasons["ecc_errors_observed"] = true
	}
	if g.Temperature != nil && *g.Temperature >= 85 {
		reasons["high_temperature"] = true
	}
	return reasons
}

func canClear(reason string, g model.GPU) bool {
	if g.Status != "ok" || g.Fields["inventory"] != "" {
		return false
	}
	switch reason {
	case "high_temperature":
		return g.Temperature != nil
	case "ecc_errors_observed":
		return g.ECC != nil
	}
	return true
}

func logGPUIncidents(tx *sql.Tx, old, s model.Snapshot) error {
	type key struct{ uuid, reason string }
	active := map[key]bool{}
	rows, err := tx.Query("SELECT uuid,reason FROM gpu_incidents WHERE node=? AND ended IS NULL", s.NodeID)
	if err != nil {
		return err
	}
	for rows.Next() {
		var k key
		if err = rows.Scan(&k.uuid, &k.reason); err != nil {
			rows.Close()
			return err
		}
		active[k] = true
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()
	previous := map[string]model.GPU{}
	for _, g := range old.GPUs {
		previous[g.UUID] = g
	}
	for _, g := range s.GPUs {
		reasons := logReasons(g)
		for reason := range reasons {
			if active[key{g.UUID, reason}] {
				continue
			}
			before, known := previous[g.UUID]
			prior := !known || logReasons(before)[reason] || !canClear(reason, before)
			_, err = tx.Exec("INSERT INTO gpu_incidents(node,uuid,gpu_index,reason,opened,prior,temp,ecc) VALUES(?,?,?,?,?,?,?,?)", s.NodeID, g.UUID, g.Index, reason, s.At, prior, g.Temperature, g.ECC)
			if err != nil {
				return err
			}
		}
		for k := range active {
			if k.uuid == g.UUID && !reasons[k.reason] && canClear(k.reason, g) {
				_, err = tx.Exec("UPDATE gpu_incidents SET ended=? WHERE node=? AND uuid=? AND reason=? AND ended IS NULL", s.At, s.NodeID, g.UUID, k.reason)
				if err != nil {
					return err
				}
			}
		}
	}
	return nil
}

func (h *Hub) incidentLog(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	query := `SELECT i.id,i.node,COALESCE(n.name,i.node),i.uuid,i.gpu_index,i.reason,i.opened,i.ended,i.prior,i.temp,i.ecc FROM gpu_incidents i LEFT JOIN nodes n ON n.id=i.node WHERE 1=1`
	args := []any{}
	if node := q.Get("node"); node != "" {
		query += " AND i.node=?"
		args = append(args, node)
	}
	if q.Get("active") == "1" {
		query += " AND ended IS NULL"
	}
	if cursor := q.Get("before"); cursor != "" {
		id, err := strconv.ParseInt(cursor, 10, 64)
		if err != nil || id <= 0 {
			fail(w, 400, "无效游标")
			return
		}
		query += " AND i.id<?"
		args = append(args, id)
	}
	rows, err := h.readers.Query(query+" ORDER BY i.id DESC LIMIT 101", args...)
	if err != nil {
		fail(w, 500, "读取异常日志失败")
		return
	}
	defer rows.Close()
	type entry struct {
		ID     int64    `json:"id"`
		Node   string   `json:"node"`
		Name   string   `json:"name"`
		UUID   string   `json:"uuid"`
		Index  int      `json:"index"`
		Reason string   `json:"reason"`
		Opened int64    `json:"opened"`
		Ended  *int64   `json:"ended"`
		Prior  bool     `json:"prior"`
		Temp   *float64 `json:"temp"`
		ECC    *float64 `json:"ecc"`
	}
	entries := []entry{}
	more := false
	for rows.Next() {
		if len(entries) == 100 {
			more = true
			break
		}
		var x entry
		if err = rows.Scan(&x.ID, &x.Node, &x.Name, &x.UUID, &x.Index, &x.Reason, &x.Opened, &x.Ended, &x.Prior, &x.Temp, &x.ECC); err != nil {
			fail(w, 500, "读取日志记录失败")
			return
		}
		entries = append(entries, x)
	}
	if rows.Err() != nil {
		fail(w, 500, "读取异常日志失败")
		return
	}
	respond(w, 200, map[string]any{"entries": entries, "more": more})
}
