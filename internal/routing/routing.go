// Package routing validates DNS suffixes shared by the resolver and lab.
package routing

import (
	"fmt"
	"strings"
)

// NormalizeSuffix canonicalizes a DNS suffix. The default route is configured
// separately, so a suffix must contain at least one label.
func NormalizeSuffix(suffix string) (string, error) {
	suffix = strings.ToLower(strings.TrimSuffix(strings.TrimSpace(suffix), "."))
	if len(suffix) == 0 || len(suffix) > 253 {
		return "", fmt.Errorf("invalid DNS suffix %q", suffix)
	}
	for _, label := range strings.Split(suffix, ".") {
		if len(label) == 0 || len(label) > 63 {
			return "", fmt.Errorf("invalid DNS suffix %q", suffix)
		}
		for _, c := range label {
			if !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-' || c == '_') {
				return "", fmt.Errorf("invalid DNS suffix %q", suffix)
			}
		}
	}
	return suffix + ".", nil
}

// Select returns the closest explicitly routed ancestor of name, or fallback.
// Walking labels prevents example.test from matching notexample.test.
func Select(name string, routes map[string]string, fallback string) (target, suffix string) {
	if len(routes) > 0 {
		name = strings.ToLower(name)
		for {
			if target, ok := routes[name]; ok {
				return target, name
			}
			_, rest, found := strings.Cut(name, ".")
			if !found || rest == "" {
				break
			}
			name = rest
		}
	}
	return fallback, ""
}
