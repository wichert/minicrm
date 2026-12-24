// Command dev-oidc runs a lightweight dummy OAuth2/OIDC identity server for local development and CI E2E testing.
package main

import (
	"context"
	"errors"
	"flag"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/wichert/minicrm/internal/auth/devidm"
)

// defaultRedirectURLs covers a MiniCRM instance running on its default local port.
const defaultRedirectURLs = "http://localhost:8080/auth/callback,http://127.0.0.1:8080/auth/callback"

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
	slog.SetDefault(logger)

	if err := run(logger); err != nil {
		logger.Error("dev_oidc_fatal", slog.String("error", err.Error()))
		os.Exit(1)
	}
}

func run(logger *slog.Logger) error {
	addr := flag.String("addr", envOrDefault("DEV_OIDC_ADDR", "127.0.0.1:9000"), "HTTP listen address")
	issuer := flag.String("issuer", envOrDefault("DEV_OIDC_ISSUER_URL", ""), "OIDC issuer URL (defaults to http://<addr>)")
	clientID := flag.String("client-id", envOrDefault("DEV_OIDC_CLIENT_ID", ""), "Optional expected OAuth2 client_id")
	clientSecret := flag.String("client-secret", envOrDefault("DEV_OIDC_CLIENT_SECRET", ""), "Optional expected OAuth2 client_secret")
	redirectURLs := flag.String("redirect-urls", envOrDefault("DEV_OIDC_REDIRECT_URLS", defaultRedirectURLs), "Comma-separated client callback URLs that /authorize may redirect to (exact match)")
	sub := flag.String("sub", envOrDefault("DEV_OIDC_SUB", "dev-admin-sub"), "Fixed OIDC subject (sub) claim")
	email := flag.String("email", envOrDefault("DEV_OIDC_EMAIL", "admin@example.com"), "Fixed OIDC email claim")
	name := flag.String("name", envOrDefault("DEV_OIDC_NAME", "Dev Admin"), "Fixed OIDC name claim")
	groupsFlag := flag.String("groups", envOrDefault("DEV_OIDC_GROUPS", ""), "Comma-separated OIDC groups claim values")
	flag.Parse()

	issuerURL := strings.TrimSpace(*issuer)
	if issuerURL == "" {
		issuerURL = "http://" + strings.TrimSpace(*addr)
	}

	idm, err := devidm.NewServer(devidm.Config{
		IssuerURL:    issuerURL,
		ClientID:     *clientID,
		ClientSecret: *clientSecret,
		RedirectURIs: splitList(*redirectURLs),
		Subject:      *sub,
		Email:        *email,
		Name:         *name,
		Groups:       splitList(*groupsFlag),
	})
	if err != nil {
		return err
	}

	srv := &http.Server{
		Addr:              *addr,
		Handler:           idm.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      10 * time.Second,
		IdleTimeout:       30 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdownCtx)
	}()

	logger.Info("dev_oidc_listening",
		slog.String("addr", *addr),
		slog.String("issuer_url", issuerURL),
		slog.Any("redirect_urls", splitList(*redirectURLs)),
		slog.String("sub", *sub),
		slog.String("email", *email),
		slog.String("name", *name),
		slog.Any("groups", splitList(*groupsFlag)),
	)

	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

// splitList parses a comma-separated list, dropping blank entries.
func splitList(raw string) []string {
	var out []string
	for _, part := range strings.Split(raw, ",") {
		if v := strings.TrimSpace(part); v != "" {
			out = append(out, v)
		}
	}
	return out
}

func envOrDefault(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}
