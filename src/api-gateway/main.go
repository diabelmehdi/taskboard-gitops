package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/google/uuid"
	"github.com/lib/pq"
	"github.com/redis/go-redis/v9"
)

// ── Models ──

type Incident struct {
	ID          string   `json:"id"`
	Title       string   `json:"title"`
	Description string   `json:"description,omitempty"`
	Severity    string   `json:"severity"`
	Status      string   `json:"status"`
	Service     string   `json:"service,omitempty"`
	Tags        []string `json:"tags,omitempty"`
	CreatedAt   string   `json:"created_at"`
	UpdatedAt   string   `json:"updated_at"`
	ResolvedAt  *string  `json:"resolved_at,omitempty"`
}

// ── Database ──

var db *sql.DB

func initDB() {
	password := env("PG_PASSWORD", "")
	if pwFile := env("PG_PASSWORD_FILE", ""); pwFile != "" {
		data, err := os.ReadFile(pwFile)
		if err != nil {
			log.Fatalf("FATAL: Cannot read PG_PASSWORD_FILE %s: %v", pwFile, err)
		}
		password = strings.TrimSpace(string(data))
	}
	if password == "" {
		log.Fatal("FATAL: No PostgreSQL password configured. Set PG_PASSWORD or PG_PASSWORD_FILE.")
	}

	dsn := fmt.Sprintf("host=%s port=%s user=%s password=%s dbname=%s sslmode=disable",
		env("PG_HOST", "postgresql.data.svc.cluster.local"),
		env("PG_PORT", "5432"),
		env("PG_USER", "incidentops"),
		password,
		env("PG_DATABASE", "incidentops"),
	)

	var err error
	for i := 0; i < 30; i++ {
		db, err = sql.Open("postgres", dsn)
		if err == nil {
			err = db.Ping()
		}
		if err == nil {
			log.Printf("Connected to PostgreSQL at %s:%s", env("PG_HOST", "postgresql.data.svc.cluster.local"), env("PG_PORT", "5432"))
			break
		}
		log.Printf("Waiting for PostgreSQL (%d/30): %v", i+1, err)
		time.Sleep(2 * time.Second)
	}
	if err != nil {
		log.Fatalf("FATAL: PostgreSQL is required but unavailable after 30 attempts: %v", err)
	}

	db.SetMaxOpenConns(10)
	db.SetMaxIdleConns(5)
	db.SetConnMaxLifetime(5 * time.Minute)

	migrate()
}

func migrate() {
	if db == nil {
		return
	}
	schema := `
	CREATE TABLE IF NOT EXISTS incidents (
		id UUID PRIMARY KEY,
		title TEXT NOT NULL,
		description TEXT DEFAULT '',
		severity TEXT NOT NULL DEFAULT 'medium',
		status TEXT NOT NULL DEFAULT 'open',
		service TEXT DEFAULT '',
		tags TEXT[] DEFAULT '{}',
		created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		resolved_at TIMESTAMPTZ
	);
	CREATE INDEX IF NOT EXISTS idx_incidents_status ON incidents(status);
	CREATE INDEX IF NOT EXISTS idx_incidents_severity ON incidents(severity);
	CREATE INDEX IF NOT EXISTS idx_incidents_created ON incidents(created_at DESC);
	`
	if _, err := db.Exec(schema); err != nil {
		log.Fatalf("Migration failed: %v", err)
	}
	log.Println("Database migration complete")
	seedDB()
}

func seedDB() {
	var count int
	db.QueryRow("SELECT COUNT(*) FROM incidents").Scan(&count)
	if count > 0 {
		return
	}
	seeds := []Incident{
		{Title: "API Gateway 502 errors spike", Severity: "critical", Status: "open", Service: "api-gateway", Tags: []string{"production", "us-east"}},
		{Title: "Payment processing latency >5s", Severity: "high", Status: "acknowledged", Service: "payment-service", Tags: []string{"production", "latency"}},
		{Title: "CDN cache invalidation delay", Severity: "medium", Status: "investigating", Service: "cdn", Tags: []string{"cdn", "caching"}},
		{Title: "Monitoring dashboard slow load", Severity: "low", Status: "open", Service: "monitoring", Tags: []string{"internal", "grafana"}},
		{Title: "Auth service token rotation complete", Severity: "medium", Status: "resolved", Service: "auth-service", Tags: []string{"security", "maintenance"}},
		{Title: "Database connection pool exhaustion", Severity: "critical", Status: "investigating", Service: "database", Tags: []string{"production", "postgresql"}},
		{Title: "SSL certificate renewal warning", Severity: "high", Status: "open", Service: "cdn", Tags: []string{"tls", "cert-manager"}},
	}
	for _, s := range seeds {
		id := uuid.New().String()
		now := time.Now().UTC()
		var resolvedAt *time.Time
		if s.Status == "resolved" {
			t := now.Add(-30 * time.Minute)
			resolvedAt = &t
		}
		db.Exec(`INSERT INTO incidents (id, title, description, severity, status, service, tags, created_at, updated_at, resolved_at)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
			id, s.Title, "", s.Severity, s.Status, s.Service, pq.Array(s.Tags), now.Add(-time.Duration(len(seeds))*time.Hour), now, resolvedAt)
	}
	log.Printf("Seeded %d incidents", len(seeds))
}

func dbGetAll() ([]*Incident, error) {
	rows, err := db.Query(`SELECT id, title, description, severity, status, service, tags, created_at, updated_at, resolved_at FROM incidents ORDER BY created_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var incidents []*Incident
	for rows.Next() {
		i := &Incident{}
		var tags pq.StringArray
		var resolvedAt sql.NullTime
		var createdAt, updatedAt time.Time
		if err := rows.Scan(&i.ID, &i.Title, &i.Description, &i.Severity, &i.Status, &i.Service, &tags, &createdAt, &updatedAt, &resolvedAt); err != nil {
			continue
		}
		i.Tags = []string(tags)
		i.CreatedAt = createdAt.Format(time.RFC3339)
		i.UpdatedAt = updatedAt.Format(time.RFC3339)
		if resolvedAt.Valid {
			s := resolvedAt.Time.Format(time.RFC3339)
			i.ResolvedAt = &s
		}
		incidents = append(incidents, i)
	}
	return incidents, nil
}

func dbCreate(i *Incident) error {
	i.ID = uuid.New().String()
	now := time.Now().UTC().Format(time.RFC3339)
	i.CreatedAt = now
	i.UpdatedAt = now
	if i.Status == "" {
		i.Status = "open"
	}
	if i.Severity == "" {
		i.Severity = "medium"
	}
	_, err := db.Exec(`INSERT INTO incidents (id, title, description, severity, status, service, tags, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
		i.ID, i.Title, i.Description, i.Severity, i.Status, i.Service, pq.Array(i.Tags), i.CreatedAt, i.UpdatedAt)
	return err
}

func dbUpdate(id string, updates map[string]interface{}) (*Incident, error) {
	sets := []string{"updated_at = NOW()"}
	args := []interface{}{}
	idx := 1
	for k, v := range updates {
		switch k {
		case "status", "severity", "title", "description", "service":
			sets = append(sets, fmt.Sprintf("%s = $%d", k, idx))
			args = append(args, v)
			idx++
		case "resolved_at":
			sets = append(sets, fmt.Sprintf("resolved_at = $%d", idx))
			args = append(args, v)
			idx++
		}
	}
	args = append(args, id)
	query := fmt.Sprintf("UPDATE incidents SET %s WHERE id = $%d RETURNING id, title, description, severity, status, service, tags, created_at, updated_at, resolved_at", strings.Join(sets, ", "), idx)
	i := &Incident{}
	var tags pq.StringArray
	var resolvedAt sql.NullTime
	var createdAt, updatedAt time.Time
	err := db.QueryRow(query, args...).Scan(&i.ID, &i.Title, &i.Description, &i.Severity, &i.Status, &i.Service, &tags, &createdAt, &updatedAt, &resolvedAt)
	if err != nil {
		return nil, err
	}
	i.Tags = []string(tags)
	i.CreatedAt = createdAt.Format(time.RFC3339)
	i.UpdatedAt = updatedAt.Format(time.RFC3339)
	if resolvedAt.Valid {
		s := resolvedAt.Time.Format(time.RFC3339)
		i.ResolvedAt = &s
	}
	return i, nil
}

func dbDelete(id string) error {
	res, err := db.Exec("DELETE FROM incidents WHERE id = $1", id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("not found")
	}
	return nil
}

// ── Redis ──

var rdb *redis.Client

func initRedis() {
	addr := env("REDIS_ADDR", "redis.data.svc.cluster.local:6379")
	rdb = redis.NewClient(&redis.Options{Addr: addr, Password: env("REDIS_PASSWORD", ""), DB: 0, DialTimeout: 5 * time.Second})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := rdb.Ping(ctx).Err(); err != nil {
		log.Printf("WARNING: Redis unavailable at %s: %v", addr, err)
	} else {
		log.Printf("Connected to Redis at %s", addr)
	}
}

func publishEvent(action, incidentID string) {
	if rdb == nil {
		return
	}
	msg, _ := json.Marshal(map[string]string{"type": "incident_update", "action": action, "incident_id": incidentID})
	rdb.Publish(context.Background(), "incident_events", string(msg))
}

// ── Rate Limiter ──

func rateLimit(ip string) bool {
	if rdb == nil {
		return true
	}
	ctx := context.Background()
	key := fmt.Sprintf("rl:%s", ip)
	count, err := rdb.Incr(ctx, key).Result()
	if err != nil {
		return true
	}
	if count == 1 {
		rdb.Expire(ctx, key, time.Minute)
	}
	return count <= 120
}

// ── Middleware ──

func cors(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
		if r.Method == "OPTIONS" {
			w.WriteHeader(204)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func logging(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		next.ServeHTTP(w, r)
		log.Printf("%s %s %s %v", r.Method, r.URL.Path, r.RemoteAddr, time.Since(start))
	})
}

func j(w http.ResponseWriter, code int, data interface{}) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(data)
}

// ── Main ──

func main() {
	initRedis()
	initDB()

	mux := http.NewServeMux()

	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		status := map[string]string{"status": "ok", "service": "api-gateway", "version": "1.1.0"}
		if err := db.Ping(); err != nil {
			status["status"] = "degraded"
			status["postgres"] = "disconnected"
		} else {
			status["postgres"] = "connected"
		}
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if rdb != nil {
			if err := rdb.Ping(ctx).Err(); err != nil {
				status["redis"] = "disconnected"
			} else {
				status["redis"] = "connected"
			}
		}
		j(w, 200, status)
	})

	mux.HandleFunc("/metrics", func(w http.ResponseWriter, r *http.Request) {
		incidents, _ := dbGetAll()
		w.Header().Set("Content-Type", "text/plain")
		fmt.Fprintf(w, "# HELP incidents_total Total incidents\n# TYPE incidents_total gauge\nincidents_total %d\n", len(incidents))
		for _, sev := range []string{"critical", "high", "medium", "low"} {
			c := 0
			for _, i := range incidents {
				if i.Severity == sev {
					c++
				}
			}
			fmt.Fprintf(w, "incidents_severity{severity=\"%s\"} %d\n", sev, c)
		}
	})

	mux.HandleFunc("/incidents", func(w http.ResponseWriter, r *http.Request) {
		ip := strings.Split(r.RemoteAddr, ":")[0]
		if !rateLimit(ip) {
			j(w, 429, map[string]string{"error": "rate limit exceeded"})
			return
		}
		switch r.Method {
		case "GET":
			incidents, err := dbGetAll()
			if err != nil {
				j(w, 500, map[string]string{"error": err.Error()})
				return
			}
			j(w, 200, map[string]interface{}{"incidents": incidents, "count": len(incidents)})
		case "POST":
			var inc Incident
			if err := json.NewDecoder(r.Body).Decode(&inc); err != nil {
				j(w, 400, map[string]string{"error": "invalid JSON"})
				return
			}
			if inc.Title == "" {
				j(w, 400, map[string]string{"error": "title is required"})
				return
			}
			if err := dbCreate(&inc); err != nil {
				j(w, 500, map[string]string{"error": err.Error()})
				return
			}
			publishEvent("created", inc.ID)
			j(w, 201, map[string]interface{}{"incident": inc, "id": inc.ID})
		default:
			w.WriteHeader(405)
		}
	})

	mux.HandleFunc("/incidents/", func(w http.ResponseWriter, r *http.Request) {
		id := strings.TrimPrefix(r.URL.Path, "/incidents/")
		if id == "" {
			w.WriteHeader(400)
			return
		}
		switch r.Method {
		case "PATCH":
			var updates map[string]interface{}
			if err := json.NewDecoder(r.Body).Decode(&updates); err != nil {
				j(w, 400, map[string]string{"error": "invalid JSON"})
				return
			}
			inc, err := dbUpdate(id, updates)
			if err != nil {
				j(w, 404, map[string]string{"error": "not found"})
				return
			}
			publishEvent("updated", id)
			j(w, 200, map[string]interface{}{"incident": inc})
		case "DELETE":
			if err := dbDelete(id); err != nil {
				j(w, 404, map[string]string{"error": "not found"})
				return
			}
			publishEvent("deleted", id)
			j(w, 200, map[string]string{"status": "deleted"})
		default:
			w.WriteHeader(405)
		}
	})

	handler := logging(cors(mux))
	port := env("PORT", "8080")
	srv := &http.Server{Addr: ":" + port, Handler: handler, ReadTimeout: 10 * time.Second, WriteTimeout: 10 * time.Second, IdleTimeout: 60 * time.Second}

	go func() {
		ch := make(chan os.Signal, 1)
		signal.Notify(ch, syscall.SIGINT, syscall.SIGTERM)
		<-ch
		log.Println("Shutting down...")
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		srv.Shutdown(ctx)
	}()

	log.Printf("API Gateway starting on :%s", port)
	if err := srv.ListenAndServe(); err != http.ErrServerClosed {
		log.Fatalf("Server error: %v", err)
	}
}

func env(k, d string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return d
}
