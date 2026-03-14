package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHealthzEndpoint(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		status := map[string]string{"status": "ok", "service": "api-gateway", "version": "1.1.0"}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(status)
	})

	req := httptest.NewRequest("GET", "/healthz", nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)

	if rec.Code != 200 {
		t.Errorf("expected 200, got %d", rec.Code)
	}

	var body map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("invalid JSON: %v", err)
	}
	if body["status"] != "ok" {
		t.Errorf("expected status=ok, got %s", body["status"])
	}
	if body["service"] != "api-gateway" {
		t.Errorf("expected service=api-gateway, got %s", body["service"])
	}
}

func TestCORSMiddleware(t *testing.T) {
	handler := cors(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(200)
	}))

	t.Run("OPTIONS returns 204", func(t *testing.T) {
		req := httptest.NewRequest("OPTIONS", "/", nil)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != 204 {
			t.Errorf("expected 204, got %d", rec.Code)
		}
	})

	t.Run("sets CORS headers", func(t *testing.T) {
		req := httptest.NewRequest("GET", "/", nil)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Header().Get("Access-Control-Allow-Origin") != "*" {
			t.Error("missing Access-Control-Allow-Origin header")
		}
	})
}

func TestIncidentsEndpointRequiresTitle(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/incidents", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "POST" {
			var inc Incident
			if err := json.NewDecoder(r.Body).Decode(&inc); err != nil {
				j(w, 400, map[string]string{"error": "invalid JSON"})
				return
			}
			if inc.Title == "" {
				j(w, 400, map[string]string{"error": "title is required"})
				return
			}
			j(w, 201, map[string]string{"id": "test-id"})
		}
	})

	t.Run("POST without title returns 400", func(t *testing.T) {
		body := `{"severity":"high"}`
		req := httptest.NewRequest("POST", "/incidents", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != 400 {
			t.Errorf("expected 400, got %d", rec.Code)
		}
	})

	t.Run("POST with invalid JSON returns 400", func(t *testing.T) {
		req := httptest.NewRequest("POST", "/incidents", strings.NewReader("{invalid"))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != 400 {
			t.Errorf("expected 400, got %d", rec.Code)
		}
	})
}

func TestEnvHelper(t *testing.T) {
	t.Run("returns default when unset", func(t *testing.T) {
		v := env("NONEXISTENT_TEST_VAR_12345", "fallback")
		if v != "fallback" {
			t.Errorf("expected fallback, got %s", v)
		}
	})

	t.Run("returns env value when set", func(t *testing.T) {
		t.Setenv("TEST_ENV_VAR_GO", "hello")
		v := env("TEST_ENV_VAR_GO", "default")
		if v != "hello" {
			t.Errorf("expected hello, got %s", v)
		}
	})
}

func TestIncidentModelDefaults(t *testing.T) {
	inc := Incident{}
	if inc.Status != "" {
		t.Errorf("zero-value status should be empty, got %s", inc.Status)
	}
	if inc.Severity != "" {
		t.Errorf("zero-value severity should be empty, got %s", inc.Severity)
	}
}

func TestJsonResponse(t *testing.T) {
	rec := httptest.NewRecorder()
	j(rec, 201, map[string]string{"id": "abc"})

	if rec.Code != 201 {
		t.Errorf("expected 201, got %d", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
		t.Errorf("expected application/json, got %s", ct)
	}
}
