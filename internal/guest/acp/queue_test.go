package acp

import (
	"encoding/json"
	"testing"
)

func queuedTotal(sub *wsSubscriber) (int, int) {
	sub.mu.Lock()
	defer sub.mu.Unlock()
	return len(sub.queue), sub.queued
}

func isClosed(sub *wsSubscriber) bool {
	select {
	case <-sub.closed:
		return true
	default:
		return false
	}
}

func TestSubscriberQueueStopsAtMessageCount(t *testing.T) {
	sub := newSubscriber()
	for range maxQueuedMessages {
		sub.enqueue(wsServerMsg{Type: "update", ID: "s", Update: json.RawMessage(`{"sessionUpdate":"agent_message_chunk"}`)})
	}
	if isClosed(sub) {
		t.Fatal("subscriber closed before the queue was full")
	}
	sub.enqueue(wsServerMsg{Type: "update", ID: "s", Update: json.RawMessage(`{"sessionUpdate":"agent_message_chunk"}`)})
	if !isClosed(sub) {
		t.Fatal("a queue past maxQueuedMessages must close the subscriber")
	}
	if count, _ := queuedTotal(sub); count > maxQueuedMessages {
		t.Fatalf("queue kept %d messages, want at most %d", count, maxQueuedMessages)
	}
	sub.enqueue(wsServerMsg{Type: "update", ID: "s"})
	if count, _ := queuedTotal(sub); count > maxQueuedMessages {
		t.Fatalf("enqueue after close grew the queue to %d messages", count)
	}
}

func TestSubscriberQueueStopsAtByteBudget(t *testing.T) {
	sub := newSubscriber()
	big := json.RawMessage(`"` + string(make([]byte, 1<<20)) + `"`)
	for range 4 {
		sub.enqueue(wsServerMsg{Type: "update", ID: "s", Update: big})
	}
	if isClosed(sub) {
		t.Fatal("subscriber closed before the byte budget was reached")
	}
	for range 8 {
		sub.enqueue(wsServerMsg{Type: "update", ID: "s", Update: big})
	}
	if !isClosed(sub) {
		t.Fatal("a queue past maxQueuedBytes must close the subscriber")
	}
	if _, size := queuedTotal(sub); size > maxQueuedBytes {
		t.Fatalf("queue holds %d bytes, want at most %d", size, maxQueuedBytes)
	}
}

func TestSubscriberPopAllReleasesTheBudget(t *testing.T) {
	sub := newSubscriber()
	sub.enqueue(wsServerMsg{Type: "update", ID: "s", Update: json.RawMessage(`{"a":1}`)})
	if msgs := sub.popAll(); len(msgs) != 1 {
		t.Fatalf("popAll returned %d messages, want 1", len(msgs))
	}
	if _, size := queuedTotal(sub); size != 0 {
		t.Fatalf("popAll left %d bytes queued", size)
	}
	if sub.popAll() != nil {
		t.Fatal("an empty queue pops nil")
	}
}

func TestSubscriberReplayPrecedesLiveEventsWithBoundedBatches(t *testing.T) {
	sub := newSubscriber()
	sub.enqueue(wsServerMsg{Type: "agents"})
	events := make([]SessionEvent, maxQueuedMessages+1)
	for i := range events {
		events[i].Update = json.RawMessage(`{"sessionUpdate":"agent_message_chunk"}`)
	}
	sub.startReplay(wsServerMsg{Type: "session", ID: "s"}, events, nil, wsServerMsg{Type: "replay.done", ID: "s"}, false)
	sub.enqueue(wsServerMsg{Type: "turn", ID: "s", Status: "finished"})
	seen, updates := 0, 0
	done := false
	for batch := sub.popAll(); len(batch) > 0; batch = sub.popAll() {
		size := 0
		for _, msg := range batch {
			size += msg.sizeBytes()
			if seen == 0 && msg.Type != "agents" {
				t.Fatal("agents must precede replay")
			}
			if seen == 1 && msg.Type != "session" {
				t.Fatal("session header must precede history")
			}
			if msg.Type == "update" {
				if done {
					t.Fatal("history after replay.done")
				}
				updates++
			}
			if msg.Type == "replay.done" {
				done = true
			}
			if msg.Type == "turn" && !done {
				t.Fatal("live turn overtook replay")
			}
			seen++
		}
		if size > maxQueuedBytes || len(batch) > maxQueuedMessages {
			t.Fatal("replay writer batch exceeded queue bounds")
		}
	}
	if updates != len(events) || seen != len(events)+4 || !done || isClosed(sub) {
		t.Fatalf("incomplete replay: updates=%d messages=%d done=%v closed=%v", updates, seen, done, isClosed(sub))
	}
}
