package views

import "testing"

func TestPlatformFor(t *testing.T) {
	for agent, want := range map[string]string{
		"Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)":     "ios",
		"Mozilla/5.0 (iPad; CPU OS 18_7 like Mac OS X)":              "ios",
		"Mozilla/5.0 (iPod touch; CPU iPhone OS 15_8 like Mac OS X)": "ios",
		"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)":            "ios", // Also an iPad.
		"Mozilla/5.0 (Linux; Android 10; K)":                         "android",
		"Mozilla/5.0 (Windows NT 10.0; Win64; x64)":                  "android",
		"": "android",
	} {
		if got := PlatformFor(agent); got != want {
			t.Errorf("PlatformFor(%q) = %q, want %q", agent, got, want)
		}
	}
}
