package tests

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestLabBranchRouting(t *testing.T) {
	dir := t.TempDir()
	resolver := build(t, dir, "dns", ".")
	controller := build(t, dir, "lab", "./cmd/lab")
	base, wait, _ := launch(t, controller, resolver)
	client := &http.Client{Timeout: 5 * time.Second}
	ports := freePorts(t, 5)

	type rule struct {
		Suffix string `json:"suffix"`
		Target string `json:"target"`
	}
	type node struct {
		ID       string                       `json:"id"`
		Label    string                       `json:"label"`
		Address  string                       `json:"address,omitempty"`
		Port     int                          `json:"port"`
		Upstream string                       `json:"upstream"`
		Cache    bool                         `json:"cache"`
		Timeout  int                          `json:"timeoutMs"`
		Records  map[string]map[string]string `json:"records"`
		Routes   []rule                       `json:"routes"`
	}
	newNode := func(id string, port int, names map[string]string) node {
		records := make(map[string]map[string]string)
		for name, ip := range names {
			records[name] = map[string]string{"A": ip}
		}
		return node{ID: id, Label: id, Port: port, Timeout: 400, Records: records}
	}
	front := newNode("front", ports[0], map[string]string{"local.corp.test": "192.0.2.1"})
	front.Upstream = "fallback"
	front.Cache = true
	front.Routes = []rule{{"Corp.TEST.", "corp"}, {"dev.corp.test", "dev"}}
	corp := newNode("corp", ports[1], map[string]string{
		"corp.test":         "192.0.2.2",
		"app.dev.corp.test": "192.0.2.99", // More specific front route must win.
		"notcorp.test":      "192.0.2.99", // Match at a DNS label boundary.
	})
	corp.Routes = []rule{{"ops.corp.test", "ops"}}
	dev := newNode("dev", ports[2], map[string]string{"app.dev.corp.test": "192.0.2.3"})
	ops := newNode("ops", ports[3], map[string]string{"app.ops.corp.test": "192.0.2.4"})
	fallback := newNode("fallback", ports[4], map[string]string{
		"notcorp.test": "192.0.2.5", "absent.dev.corp.test": "192.0.2.99",
	})
	config := func(entry, draft string, frontNode, corpNode node) any {
		return map[string]any{"entry": entry, "draftId": draft, "nodes": []node{frontNode, corpNode, dev, ops, fallback}}
	}

	request(t, client, base, "run", config("front", "first", front, corp), 204)
	for _, tc := range []struct{ name, ip string }{
		{"local.corp.test", "192.0.2.1"},
		{"CORP.TEST", "192.0.2.2"},
		{"app.dev.corp.test", "192.0.2.3"},
		{"app.ops.corp.test", "192.0.2.4"},
		{"notcorp.test", "192.0.2.5"},
	} {
		result := query(t, client, base, tc.name, 1)
		if result.RCode == nil || *result.RCode != 0 || len(result.Answers) != 1 || result.Answers[0].Value != tc.ip {
			t.Fatalf("%s: got %+v, want %s", tc.name, result, tc.ip)
		}
	}
	// A matched branch's refusal comes back as-is, even if the default has data.
	result := query(t, client, base, "absent.dev.corp.test", 1)
	if result.RCode == nil || *result.RCode != 5 {
		t.Fatalf("expected branch REFUSED, got %+v", result)
	}
	var nestedRoute bool
	for _, event := range readEvents(t, client, base) {
		if event.Kind == "route" && event.Node == "corp" && event.Detail == "ops.corp.test." {
			nestedRoute = true
			break
		}
	}
	if !nestedRoute {
		t.Fatal("expected nested branch route in live trace")
	}
	if got := string(request(t, client, base, "query", map[string]any{
		"name": "corp.test", "type": 1, "timeoutMs": 1000, "draftId": "edited",
	}, 409)); !strings.Contains(got, "Remake") {
		t.Fatalf("stale draft error: %s", got)
	}

	cyc := corp
	cyc.Routes = []rule{{"loop.test", "front"}}
	if got := string(request(t, client, base, "remake", config("front", "edited", front, cyc), 400)); !strings.Contains(got, "cycle") {
		t.Fatalf("cycle error: %s", got)
	}
	duplicate := front
	duplicate.Routes = append(append([]rule(nil), front.Routes...), rule{"corp.test", "fallback"})
	if got := string(request(t, client, base, "remake", config("front", "edited", duplicate, corp), 400)); !strings.Contains(got, "duplicate route") {
		t.Fatalf("duplicate suffix error: %s", got)
	}
	invalid := front
	invalid.Routes = []rule{{"corp..test", "corp"}}
	request(t, client, base, "remake", config("front", "edited", invalid, corp), 400)
	// Invalid edits must leave the active topology available.
	if result := query(t, client, base, "app.dev.corp.test", 1); len(result.Answers) != 1 {
		t.Fatalf("active topology lost after invalid remake: %+v", result)
	}
	request(t, client, base, "remake", config("corp", "edited", front, corp), 204)
	data := request(t, client, base, "query", map[string]any{
		"name": "app.dev.corp.test", "type": 1, "timeoutMs": 1000, "draftId": "edited",
	}, 200)
	var updated struct{ Answers []struct{ Value string } }
	if err := json.Unmarshal(data, &updated); err != nil || len(updated.Answers) != 1 || updated.Answers[0].Value != "192.0.2.99" {
		t.Fatalf("Host should query its changed entry directly: %s %v", data, err)
	}
	// External nodes can be selected as upstreams even with caching enabled.
	// Use a documentation address and never send a query to it.
	external := node{ID: "external", Label: "External", Address: "192.0.2.53:53"}
	front.Upstream = external.ID
	front.Routes = append(front.Routes, rule{"com", external.ID})
	externalConfig := func(entry string) any {
		return map[string]any{"entry": entry, "nodes": []node{front, corp, dev, ops, external}}
	}
	if got := string(request(t, client, base, "remake", externalConfig("external"), 400)); !strings.Contains(got, "Host to a local resolver") {
		t.Fatalf("external Host target error: %s", got)
	}
	request(t, client, base, "remake", externalConfig("front"), 204)
	if result := query(t, client, base, "app.dev.corp.test", 1); len(result.Answers) != 1 || result.Answers[0].Value != "192.0.2.3" {
		t.Fatalf("local branch with external sibling: %+v", result)
	}

	request(t, client, base, "quit", struct{}{}, 204)
	wait()
	for _, port := range ports {
		assertFree(t, port)
	}
}
