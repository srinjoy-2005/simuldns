package main

import (
	"encoding/json"
	"fmt"
	"net"
	"net/netip"
	"strconv"
	"strings"
	"time"

	"dns/internal/routing"
)

type topology struct {
	Entry   string `json:"entry"`
	DraftID string `json:"draftId"`
	Nodes   []node `json:"nodes"`
}

type node struct {
	ID        string          `json:"id"`
	Label     string          `json:"label"`
	Port      int             `json:"port"`
	Upstream  string          `json:"upstream"`
	Routes    []route         `json:"routes"`
	Address   string          `json:"address"`
	Cache     bool            `json:"cache"`
	DelayMS   int             `json:"delayMs"`
	TimeoutMS int             `json:"timeoutMs"`
	Records   json.RawMessage `json:"records"`
}

type route struct {
	Suffix string `json:"suffix"`
	Target string `json:"target"`
}

func (n node) endpoint() string {
	if n.Address != "" {
		return n.Address
	}
	return net.JoinHostPort("127.0.0.1", strconv.Itoa(n.Port))
}

func (t topology) validate() (map[string]node, error) {
	if len(t.DraftID) > 64 {
		return nil, fmt.Errorf("draft ID is too long")
	}
	if len(t.Nodes) < 1 || len(t.Nodes) > 20 {
		return nil, fmt.Errorf("add between 1 and 20 nodes")
	}
	nodes := make(map[string]node)
	ports := make(map[int]bool)
	for _, n := range t.Nodes {
		if n.ID == "" || n.ID == "host" || len(n.ID) > 64 || strings.Contains(n.ID, "|") || nodes[n.ID].ID != "" {
			return nil, fmt.Errorf("invalid or duplicate node ID %q", n.ID)
		}
		nodes[n.ID] = n
		if n.Address != "" {
			endpoint, err := netip.ParseAddrPort(n.Address)
			if err != nil || endpoint.Port() == 0 || endpoint.Addr().IsUnspecified() {
				return nil, fmt.Errorf("%s: external endpoint must be an IP and port", n.Label)
			}
			if n.Upstream != "" || len(n.Routes) != 0 {
				return nil, fmt.Errorf("%s: external endpoints cannot have an outgoing link", n.Label)
			}
			continue
		}
		if n.Port < 1 || n.Port > 65535 || ports[n.Port] {
			return nil, fmt.Errorf("%s: invalid or duplicate UDP port %d", n.Label, n.Port)
		}
		ports[n.Port] = true
		if n.DelayMS < 0 || n.DelayMS > 120000 || n.TimeoutMS < 1 || n.TimeoutMS > 120000 {
			return nil, fmt.Errorf("%s: delay or timeout outside supported range (up to two minutes)", n.Label)
		}
		var records map[string]struct{ A, AAAA, PTR string }
		if err := json.Unmarshal(n.Records, &records); err != nil || records == nil {
			return nil, fmt.Errorf("%s: records must be a JSON object with A, AAAA or PTR fields", n.Label)
		}
	}
	if entry, ok := nodes[t.Entry]; !ok || entry.Address != "" {
		return nil, fmt.Errorf("connect Host to a local resolver")
	}
	for _, n := range t.Nodes {
		if n.Address != "" {
			endpoint, _ := netip.ParseAddrPort(n.Address)
			if endpoint.Addr().Unmap().IsLoopback() && ports[int(endpoint.Port())] {
				return nil, fmt.Errorf("%s: link to the local resolver node instead of its address", n.Label)
			}
		}
		if len(n.Routes) > 64 {
			return nil, fmt.Errorf("%s: at most 64 suffix rules are supported", n.Label)
		}
		suffixes := make(map[string]bool)
		for _, rule := range n.Routes {
			suffix, err := routing.NormalizeSuffix(rule.Suffix)
			if err != nil {
				return nil, fmt.Errorf("%s: %w", n.Label, err)
			}
			if suffixes[suffix] {
				return nil, fmt.Errorf("%s: duplicate route for %s", n.Label, suffix)
			}
			suffixes[suffix] = true
			if rule.Target == "" {
				return nil, fmt.Errorf("%s: choose a target for %s", n.Label, suffix)
			}
		}
		for _, target := range n.targets() {
			_, ok := nodes[target]
			if !ok {
				return nil, fmt.Errorf("%s: upstream node %q is missing", n.Label, target)
			}
		}
	}
	// A shared child is allowed. Only a back edge into the current path is a cycle.
	state := make(map[string]int)
	var visit func(string) error
	visit = func(id string) error {
		if state[id] == 1 {
			return fmt.Errorf("%s: forwarding cycle", nodes[id].Label)
		}
		if state[id] == 2 {
			return nil
		}
		state[id] = 1
		for _, target := range nodes[id].targets() {
			if err := visit(target); err != nil {
				return err
			}
		}
		state[id] = 2
		return nil
	}
	for _, n := range t.Nodes {
		if err := visit(n.ID); err != nil {
			return nil, err
		}
	}
	return nodes, nil
}

func (n node) targets() []string {
	targets := make([]string, 0, len(n.Routes)+1)
	if n.Upstream != "" {
		targets = append(targets, n.Upstream)
	}
	for _, rule := range n.Routes {
		targets = append(targets, rule.Target)
	}
	return targets
}

func millis(value int) string { return (time.Duration(value) * time.Millisecond).String() }
