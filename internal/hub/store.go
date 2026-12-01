package hub

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	_ "modernc.org/sqlite"
	"net/url"
	"path/filepath"
	"strings"
)

// 存储分为三层：samples/points 保存原始观测，edges 保存相邻观测的积分贡献，
// rollups 保存分钟/小时汇总。edges 允许补传插入历史样本时撤销旧积分，再计算新积分。
// nodes.snapshot 仅服务实时页面；events 仅保存进程或状态变化，避免重复记录进程表。
const schema = `
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS accounts (
    username TEXT PRIMARY KEY,
    password TEXT NOT NULL,
    role TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    hash TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    csrf TEXT NOT NULL,
    expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS nodes (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL DEFAULT '',
    code_hash TEXT NOT NULL DEFAULT '',
    code_expires INTEGER NOT NULL DEFAULT 0,
    created INTEGER NOT NULL,
    expected INTEGER NOT NULL DEFAULT 0,
    networks TEXT NOT NULL DEFAULT '[]',
    tags TEXT NOT NULL DEFAULT '[]',
    snapshot TEXT NOT NULL DEFAULT '{}',
    sample_at INTEGER NOT NULL DEFAULT 0,
    received_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS samples (
    node TEXT,
    boot TEXT,
    seq INTEGER,
    at INTEGER,
    system TEXT,
    PRIMARY KEY (node, boot, seq)
);
CREATE INDEX IF NOT EXISTS samples_at ON samples(at);
CREATE TABLE IF NOT EXISTS gpus (
    node TEXT,
    uuid TEXT,
    name TEXT,
    first_seen INTEGER,
    last_seen INTEGER,
    PRIMARY KEY (node, uuid)
);
CREATE TABLE IF NOT EXISTS points (
    node TEXT,
    uuid TEXT,
    boot TEXT,
    seq INTEGER,
    at INTEGER,
    data TEXT,
    PRIMARY KEY (node, uuid, boot, seq)
);
CREATE INDEX IF NOT EXISTS points_time ON points(node,uuid,boot,at);
CREATE TABLE IF NOT EXISTS edges (
    node TEXT,
    uuid TEXT,
    boot TEXT,
    right_seq INTEGER,
    data TEXT,
    PRIMARY KEY (node, uuid, boot, right_seq)
);
CREATE TABLE IF NOT EXISTS rollups (
    node TEXT,
    uuid TEXT,
    model TEXT,
    user_id TEXT,
    user_name TEXT,
    res INTEGER,
    bucket INTEGER,
    occupied REAL,
    weighted REAL,
    occupancy_valid REAL,
    util_valid REAL,
    memory_sum REAL,
    memory_valid REAL,
    attribution_valid REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (node, uuid, user_id, res, bucket)
);
CREATE INDEX IF NOT EXISTS rollups_time ON rollups(res,bucket);
CREATE TABLE IF NOT EXISTS gpu_incidents (
 id INTEGER PRIMARY KEY AUTOINCREMENT, node TEXT NOT NULL, uuid TEXT NOT NULL, gpu_index INTEGER NOT NULL,
 reason TEXT NOT NULL, opened INTEGER NOT NULL, ended INTEGER, prior INTEGER NOT NULL, temp REAL, ecc REAL
);
CREATE UNIQUE INDEX IF NOT EXISTS gpu_incidents_active ON gpu_incidents(node,uuid,reason) WHERE ended IS NULL;
CREATE INDEX IF NOT EXISTS gpu_incidents_node ON gpu_incidents(node,id);
CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    node TEXT,
    uuid TEXT,
    at INTEGER,
    kind TEXT,
    detail TEXT
);
CREATE INDEX IF NOT EXISTS events_time ON events(node,uuid,at);
`

const upsertRollup = `
INSERT INTO rollups VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (node, uuid, user_id, res, bucket) DO UPDATE SET
    occupied = occupied + excluded.occupied,
    weighted = weighted + excluded.weighted,
    occupancy_valid = occupancy_valid + excluded.occupancy_valid,
    util_valid = util_valid + excluded.util_valid,
    memory_sum = memory_sum + excluded.memory_sum,
    memory_valid = memory_valid + excluded.memory_valid,
    attribution_valid = attribution_valid + excluded.attribution_valid,
    user_name = excluded.user_name
`

func openStore(path string) (*sql.DB, error) {
	// Apply connection-local pragmas through the DSN so every pooled SQLite
	// connection gets the same busy-timeout and foreign-key settings.
	db, e := sql.Open("sqlite", storeDSN(path, false))
	if e != nil {
		return nil, e
	}
	// A single writer connection serializes all writes, including login/logout.
	// Read-only requests use a separate WAL pool.
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	statements := []string{
		"PRAGMA journal_mode=WAL",
		"PRAGMA busy_timeout=5000",
		"PRAGMA foreign_keys=ON",
		schema,
	}
	for _, s := range statements {
		if _, e = db.Exec(s); e != nil {
			db.Close()
			return nil, e
		}
	}
	rows, e := db.Query("PRAGMA table_info(rollups)")
	if e != nil {
		db.Close()
		return nil, e
	}
	hasAttribution := false
	for rows.Next() {
		var cid, notnull, pk int
		var name, kind string
		var def any
		rows.Scan(&cid, &name, &kind, &notnull, &def, &pk)
		if name == "attribution_valid" {
			hasAttribution = true
		}
	}
	rows.Close()
	if !hasAttribution {
		// 旧版本没有用户归属覆盖率；新增列从零开始，不能把旧数据推定为归属完整。
		if _, e = db.Exec("ALTER TABLE rollups ADD COLUMN attribution_valid REAL NOT NULL DEFAULT 0"); e != nil {
			db.Close()
			return nil, e
		}
	}
	// Create after the legacy attribution_valid column migration.
	if _, e = db.Exec(`CREATE INDEX IF NOT EXISTS rollups_stats_covering ON rollups(
        res,bucket,node,uuid,user_id,user_name,occupied,weighted,occupancy_valid,util_valid,attribution_valid
    )`); e != nil {
		db.Close()
		return nil, e
	}
	// The covering index supersedes this prefix index from earlier releases.
	if _, e = db.Exec("DROP INDEX IF EXISTS rollups_stats_lookup"); e != nil {
		db.Close()
		return nil, e
	}
	var hasTags int
	if e = db.QueryRow("SELECT count(*) FROM pragma_table_info('nodes') WHERE name='tags'").Scan(&hasTags); e == nil && hasTags == 0 {
		_, e = db.Exec("ALTER TABLE nodes ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'")
	}
	if e != nil {
		db.Close()
		return nil, e
	}
	return db, nil
}

// hash 用于高熵随机令牌和事件指纹；登录密码另用 bcrypt，不能用此函数代替。
func hash(s string) string { h := sha256.Sum256([]byte(s)); return hex.EncodeToString(h[:]) }
func marshal(v any) string { b, _ := json.Marshal(v); return string(b) }

// storeDSN escapes filenames and applies connection-local settings on every open.
func storeDSN(path string, readOnly bool) string {
	absolute, _ := filepath.Abs(path)
	uriPath := filepath.ToSlash(absolute)
	if !strings.HasPrefix(uriPath, "/") {
		uriPath = "/" + uriPath
	}
	u := url.URL{Scheme: "file", Path: uriPath}
	q := url.Values{}
	q.Add("_pragma", "busy_timeout=5000")
	q.Add("_pragma", "foreign_keys=ON")
	if readOnly {
		q.Set("mode", "ro")
		q.Add("_pragma", "query_only=ON")
	}
	u.RawQuery = q.Encode()
	return u.String()
}

func openReaders(path string) (*sql.DB, error) {
	db, err := sql.Open("sqlite", storeDSN(path, true))
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(4)
	db.SetMaxIdleConns(4)
	if err = db.Ping(); err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}
