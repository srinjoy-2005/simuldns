package main

import (
	"encoding/json"
	"fmt"
)

// loadDemo pairs the sample configuration with the records embedded for each
// local resolver. It uses the same topology validation as an edited draft.
func loadDemo() (topology, error) {
	var demo topology
	data, err := assets.ReadFile("demo/topology.json")
	if err != nil {
		return demo, err
	}
	if err := json.Unmarshal(data, &demo); err != nil {
		return demo, err
	}
	for i := range demo.Nodes {
		node := &demo.Nodes[i]
		if node.Address != "" {
			continue
		}
		records, err := assets.ReadFile("demo/" + node.ID + ".json")
		if err != nil {
			return demo, err
		}
		node.Records = records
	}
	if _, err := demo.validate(); err != nil {
		return demo, fmt.Errorf("demo topology: %w", err)
	}
	return demo, nil
}
