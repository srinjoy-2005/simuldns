package tests

import (
	"encoding/json"
	"net"
	"net/http"
	"testing"
	"time"

	"dns/internal/wire"
)

func TestBundledDemo(t *testing.T) {
	dir := t.TempDir()
	resolver := build(t, dir, "dns", ".")
	controller := build(t, dir, "lab", "./cmd/lab")
	base, wait, _ := launch(t, controller, resolver)
	client := &http.Client{Timeout: 5 * time.Second}
	endpoint := demoPublicFixture(t)

	response, err := client.Get(base + "/api/demo")
	if err != nil {
		t.Fatal(err)
	}
	var demo struct {
		Entry string           `json:"entry"`
		Nodes []map[string]any `json:"nodes"`
	}
	err = json.NewDecoder(response.Body).Decode(&demo)
	response.Body.Close()
	if err != nil || response.StatusCode != 200 || demo.Entry != "main" || len(demo.Nodes) != 12 {
		t.Fatalf("unexpected bundled topology: %d %s %d %v", response.StatusCode, demo.Entry, len(demo.Nodes), err)
	}
	ports := freePorts(t, 11)
	index := 0
	for _, node := range demo.Nodes {
		if node["id"] == "public" {
			if node["address"] != "1.1.1.1:53" {
				t.Fatalf("unexpected public upstream: %v", node["address"])
			}
			node["address"] = endpoint
			continue
		}
		if records, ok := node["records"].(map[string]any); !ok || len(records) < 2 {
			t.Fatalf("missing records for %s", node["id"])
		}
		node["port"] = ports[index]
		node["delayMs"] = 0
		index++
	}
	request(t, client, base, "run", demo, 204)
	for _, tc := range []struct {
		name  string
		kind  uint16
		value string
	}{
		{"gateway.simul.test", 1, "10.0.0.1"},
		{"intranet.simul.test", 1, "10.0.1.10"},
		{"git.eng.simul.test", 1, "10.10.0.10"},
		{"ci.build.eng.simul.test", 1, "10.10.10.10"},
		{"api.dev.eng.simul.test", 1, "10.10.20.10"},
		{"inventory.ops.simul.test", 1, "10.20.0.10"},
		{"grafana.monitoring.ops.simul.test", 28, "fd42:10:20:10::10"},
		{"ntp.net.ops.simul.test", 1, "10.20.20.10"},
		{"wiki.biz.simul.test", 1, "10.30.0.11"},
		{"ledger.finance.biz.simul.test", 1, "10.30.10.10"},
		{"tickets.support.biz.simul.test", 1, "10.30.20.10"},
		{"10.10.20.10.in-addr.arpa", 12, "grafana.monitoring.ops.simul.test."},
		{"example.com", 1, "192.0.2.59"},                  // Resolver 2's default
		{"missing.eng.simul.test", 1, "192.0.2.59"},       // Department miss
		{"missing.build.eng.simul.test", 1, "192.0.2.59"}, // Leaf miss
	} {
		result := query(t, client, base, tc.name, tc.kind)
		if result.RCode == nil || *result.RCode != 0 || len(result.Answers) != 1 || result.Answers[0].Value != tc.value {
			t.Fatalf("%s: got %+v, want %s", tc.name, result, tc.value)
		}
	}
	request(t, client, base, "quit", struct{}{}, 204)
	wait()
	for _, port := range ports {
		assertFree(t, port)
	}
}

func demoPublicFixture(t *testing.T) string {
	t.Helper()
	conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		buffer := make([]byte, 4096)
		for {
			n, client, err := conn.ReadFromUDP(buffer)
			if err != nil {
				return
			}
			request, err := wire.ParseMessage(buffer[:n])
			if err != nil || len(request.Questions) != 1 {
				continue
			}
			question := request.Questions[0]
			reply := wire.Message{
				Header:    wire.Header{ID: request.Header.ID, Flags: wire.Flags{QR: true, RA: true}},
				Questions: request.Questions,
				Answers:   []wire.ResourceRecord{{Name: question.Name, Type: 1, Class: 1, TTL: 60, Data: []byte{192, 0, 2, 59}}},
			}
			if packet, err := reply.Marshal(); err == nil {
				_, _ = conn.WriteToUDP(packet, client)
			}
		}
	}()
	t.Cleanup(func() { _ = conn.Close(); <-done })
	return conn.LocalAddr().String()
}
