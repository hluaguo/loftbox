package acp

import "time"

// Replay walks the already-loaded snapshot on the writer's schedule. Loading a
// long history must not be mistaken for a slow live-event subscriber.
type wsReplay struct {
	prefix  []wsServerMsg
	events  []SessionEvent
	pending []PermissionPrompt
	done    wsServerMsg
	index   int
	batched bool
}

func (r *wsReplay) count() int { return len(r.prefix) + len(r.events) + len(r.pending) + 1 }

func (r *wsReplay) current() wsServerMsg {
	i := r.index
	if i < len(r.prefix) {
		return r.prefix[i]
	}
	i -= len(r.prefix)
	if i < len(r.events) {
		event := r.events[i]
		msg := wsServerMsg{Type: "update", ID: r.done.ID, Update: event.Update, Replay: true}
		if !event.At.IsZero() {
			msg.At = event.At.Format(time.RFC3339Nano)
		}
		switch {
		case event.Status != "":
			msg.Type, msg.Status, msg.StopReason, msg.Error = "turn", event.Status, event.StopReason, event.Error
		case event.Permission != nil:
			msg.Type, msg.RequestID, msg.ToolCall, msg.Options = "permission", event.Permission.RequestID, event.Permission.ToolCall, event.Permission.Options
		case event.Outcome != nil:
			msg.Type, msg.RequestID, msg.Outcome = "permission.resolved", event.RequestID, event.Outcome
		}
		return msg
	}
	i -= len(r.events)
	if i < len(r.pending) {
		p := r.pending[i]
		return wsServerMsg{Type: "permission", ID: p.ID, RequestID: p.RequestID, ToolCall: p.ToolCall, Options: p.Options}
	}
	return r.done
}

func (s *wsSubscriber) startReplay(header wsServerMsg, events []SessionEvent, pending []PermissionPrompt, done wsServerMsg, batched bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	select {
	case <-s.closed:
		return
	default:
	}
	// A newer attach supersedes an unfinished replay. Frames already being
	// written precede the new session header, which resets the UI's timeline.
	s.replay = &wsReplay{prefix: append(s.queue, header), events: events, pending: pending, done: done, batched: batched}
	s.queue, s.queued = nil, 0
	s.signal()
}

func (s *wsSubscriber) signal() {
	select {
	case s.notify <- struct{}{}:
	default:
	}
}

// Called with s.mu held. Live events remain bounded in queue while history is
// sent first, preserving the snapshot/live boundary without holding Manager.mu.
func (s *wsSubscriber) popReplay() []wsServerMsg {
	r := s.replay
	var batch []wsServerMsg
	bytes := 0
	end := r.count()
	groupEvents := false
	if r.batched {
		// Keep the attach header and pending live permissions on their original frames.
		if r.index < len(r.prefix) {
			end = len(r.prefix)
		} else if r.index < len(r.prefix)+len(r.events) {
			end = len(r.prefix) + len(r.events)
			groupEvents = true
		}
	}
	for r.index < end && len(batch) < 64 {
		msg := r.current()
		size := msg.sizeBytes()
		if size > maxQueuedBytes {
			s.replay = nil
			s.close()
			return nil
		}
		if bytes+size > maxQueuedBytes || (groupEvents && len(batch) > 0 && bytes+size > 256<<10) {
			break
		}
		batch = append(batch, msg)
		bytes += size
		r.index++
	}
	if r.index == r.count() {
		s.replay = nil
	}
	if s.replay != nil || len(s.queue) > 0 {
		s.signal()
	}
	if groupEvents && len(batch) > 1 {
		return []wsServerMsg{{Type: "replay.batch", Events: batch}}
	}
	return batch
}
