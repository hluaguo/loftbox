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
