package e2e_test

import (
	"context"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/wichert/minicrm/internal/audit"
	"github.com/wichert/minicrm/internal/auth"
	"github.com/wichert/minicrm/internal/auth/devidm"
	"github.com/wichert/minicrm/internal/storage"
	"github.com/wichert/minicrm/internal/web"
	"github.com/wichert/minicrm/internal/workflow"
)

// The styles and scripts every page asks for must be in the binary, and the thread
// workspace must switch layout in CSS alone: resizing the window may not need a reload.
func TestEndToEndWorkspaceAssets(t *testing.T) {
	srv := startWorkspaceE2EServer(t)
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatalf("cookiejar.New: %v", err)
	}
	client := &http.Client{Jar: jar, Timeout: 15 * time.Second}
	get := func(path string) string {
		t.Helper()
		resp, err := client.Get(srv + path)
		if err != nil {
			t.Fatalf("GET %s: %v", path, err)
		}
		defer func() { _ = resp.Body.Close() }()
		body, err := io.ReadAll(resp.Body)
		if err != nil || resp.StatusCode != http.StatusOK {
			t.Fatalf("GET %s: status=%d err=%v", path, resp.StatusCode, err)
		}
		return string(body)
	}

	page := get("/threads")
	for _, name := range []string{"early.js", "app.css", "threads.css", "phone.css", "htmx.min.js", "editor.js", "app.js"} {
		if !strings.Contains(page, "/static/"+name) {
			t.Errorf("the thread list does not load %s", name)
		}
		get("/static/" + name)
	}
	worker := get("/sw.js")
	for _, name := range []string{"early.js", "threads.css", "phone.css"} {
		if !strings.Contains(worker, "/static/"+name) {
			t.Errorf("the service worker must cache %s with the rest of the shell", name)
		}
	}
	if css := get("/static/threads.css"); !strings.Contains(css, "@media screen and (min-width: 1280px)") || !strings.Contains(css, "@media (max-width: 1279.98px), print") {
		t.Error("threads.css must define both layouts of the workspace")
	}
}

// startWorkspaceE2EServer boots the full MiniCRM router (same shape as
// startSelfContainedE2EServers) and returns its base URL.
func startWorkspaceE2EServer(t *testing.T) string {
	t.Helper()

	idm, err := devidm.NewServer(devidm.Config{
		ClientID:     "minicrm-e2e",
		ClientSecret: "minicrm-e2e-secret",
		Subject:      "dev-admin-sub",
		Email:        "admin@example.com",
		Name:         "Dev Admin",
		Groups:       []string{"crm-support", "crm-sales"},
	})
	if err != nil {
		t.Fatalf("devidm.NewServer: %v", err)
	}
	idmSrv := httptest.NewServer(idm.Handler())
	t.Cleanup(idmSrv.Close)
	idm.SetIssuerURL(idmSrv.URL)

	store := newE2EMemStore()
	auditLogger := audit.NewLogger(store, nil)
	attStore, err := storage.NewStore(t.TempDir(), nil)
	if err != nil {
		t.Fatalf("storage.NewStore: %v", err)
	}
	sessions := auth.NewSessionManager(false)

	var handler http.Handler
	crmSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		handler.ServeHTTP(w, r)
	}))
	t.Cleanup(crmSrv.Close)
	idm.SetRedirectURIs(crmSrv.URL + "/auth/callback")

	ctx := context.Background()
	oidcProvider, err := auth.NewOIDCProvider(
		ctx,
		idmSrv.URL,
		"minicrm-e2e",
		"minicrm-e2e-secret",
		crmSrv.URL+"/auth/callback",
		"groups",
		[]string{"openid", "profile", "email", "groups"},
	)
	if err != nil {
		t.Fatalf("auth.NewOIDCProvider: %v", err)
	}

	authSvc := auth.NewService(store, auditLogger, sessions, oidcProvider, "admin@example.com",
		auth.AccountAccessRule{AccountID: "support", AccountName: "Support", OIDCGroup: "crm-support"},
		auth.AccountAccessRule{AccountID: "sales", AccountName: "Sales", OIDCGroup: "crm-sales"},
	)
	if _, _, err := authSvc.SeedBootstrapAdminAndSettings(ctx, "admin@example.com", "Dev Admin", "UTC"); err != nil {
		t.Fatalf("SeedBootstrapAdminAndSettings: %v", err)
	}
	wfSvc := workflow.NewService(store, auditLogger, nil)
	webSrv := web.NewServer(store, authSvc, wfSvc, nil, attStore, auditLogger, sessions, []web.AccountConfig{
		{ID: "support", Name: "Support", FromAddress: "support@example.com"},
		{ID: "sales", Name: "Sales", FromAddress: "sales@example.com"},
	})
	handler = web.NewRouter(webSrv, authSvc, sessions)

	return crmSrv.URL
}
