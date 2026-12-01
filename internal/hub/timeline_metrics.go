package hub

import (
	"context"
	"encoding/json"
	"gpu-monitor/internal/model"
)

type timelineMetric struct {
	At                int64    `json:"at"`
	Util              *float64 `json:"util"`
	Memory            *float64 `json:"memory"`
	MemoryPercent     *float64 `json:"memory_percent"`
	Occupancy         *float64 `json:"occupancy"`
	UtilCoverage      float64  `json:"util_coverage"`
	MemoryCoverage    float64  `json:"memory_coverage"`
	OccupancyCoverage float64  `json:"occupancy_coverage"`
}
type timelineResources struct {
	Step        int64            `json:"step"`
	MemoryTotal *float64         `json:"memory_total"`
	Points      []timelineMetric `json:"points"`
	Summary     timelineMetric   `json:"summary"`
}
type metricSums struct{ weighted, utilValid, memorySum, memoryValid, occupied, occupancyValid float64 }

func (s metricSums) metric(at int64, seconds float64, capacity *float64) timelineMetric {
	p := timelineMetric{At: at}
	if s.utilValid > 0 {
		p.Util = model.Number(s.weighted / s.utilValid * 100)
		p.UtilCoverage = min(1, s.utilValid/seconds)
	}
	if s.memoryValid > 0 {
		p.Memory = model.Number(s.memorySum / s.memoryValid)
		p.MemoryCoverage = min(1, s.memoryValid/seconds)
		if capacity != nil && *capacity > 0 {
			p.MemoryPercent = model.Number(*p.Memory / *capacity * 100)
		}
	}
	if s.occupancyValid > 0 {
		p.Occupancy = model.Number(s.occupied / s.occupancyValid * 100)
		p.OccupancyCoverage = min(1, s.occupancyValid/seconds)
	}
	return p
}

// Reuse the recorded integrals, never average bucket percentages or add user rows.
// Capacity is explicitly the latest snapshot for this UUID, not historical capacity.
func (h *Hub) timelineMetrics(ctx context.Context, gpus []timelineGPU, positions map[[2]string]int, from, to, res int64, nodeArgs []any, filter string) error {
	step := max(res, ((to-from+240*res-1)/(240*res))*res)
	capacities := map[[2]string]*float64{}
	nodes, e := h.readers.QueryContext(ctx, "SELECT id,snapshot FROM nodes")
	if e != nil {
		return e
	}
	for nodes.Next() {
		var id, raw string
		if e = nodes.Scan(&id, &raw); e != nil {
			break
		}
		var s model.Snapshot
		if json.Unmarshal([]byte(raw), &s) == nil {
			for _, g := range s.GPUs {
				capacities[[2]string{id, g.UUID}] = g.MemoryTotal
			}
		}
	}
	if e == nil {
		e = nodes.Err()
	}
	nodes.Close()
	if e != nil {
		return e
	}
	sums := make([]metricSums, len(gpus))
	for i := range gpus {
		r := &timelineResources{Step: step, MemoryTotal: capacities[[2]string{gpus[i].Node, gpus[i].UUID}], Points: []timelineMetric{}}
		for at := from; at < to; at += step {
			r.Points = append(r.Points, timelineMetric{At: at})
		}
		gpus[i].Resources = r
	}
	args := []any{from, step, res, from, to}
	args = append(args, nodeArgs...)
	rows, e := h.readers.QueryContext(ctx, `SELECT node,uuid,(bucket-?)/?,SUM(weighted),SUM(util_valid),SUM(memory_sum),SUM(memory_valid),SUM(occupied),SUM(occupancy_valid)
 FROM rollups WHERE res=? AND bucket>=? AND bucket<? AND user_id=''`+filter+` GROUP BY node,uuid,3`, args...)
	if e != nil {
		return e
	}
	defer rows.Close()
	for rows.Next() {
		var node, uuid string
		var index int
		var s metricSums
		if e = rows.Scan(&node, &uuid, &index, &s.weighted, &s.utilValid, &s.memorySum, &s.memoryValid, &s.occupied, &s.occupancyValid); e != nil {
			return e
		}
		if i, ok := positions[[2]string{node, uuid}]; ok {
			r := gpus[i].Resources
			if index < 0 || index >= len(r.Points) {
				continue
			}
			at := from + int64(index)*step
			r.Points[index] = s.metric(at, float64(min(to, at+step)-at)/1000, r.MemoryTotal)
			sums[i].weighted += s.weighted
			sums[i].utilValid += s.utilValid
			sums[i].memorySum += s.memorySum
			sums[i].memoryValid += s.memoryValid
			sums[i].occupied += s.occupied
			sums[i].occupancyValid += s.occupancyValid
		}
	}
	if e = rows.Err(); e != nil {
		return e
	}
	for i := range gpus {
		r := gpus[i].Resources
		r.Summary = sums[i].metric(from, float64(to-from)/1000, r.MemoryTotal)
	}
	return nil
}
