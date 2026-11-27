package clock_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"loftbox/internal/shared/clock"
)

func TestFakeAdvanceFiresDueWaiters(t *testing.T) {
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	f := clock.NewFake(start)
	early, late := f.After(time.Second), f.After(time.Minute)
	f.Advance(2 * time.Second)
	select {
	case got := <-early:
		if !got.Equal(start.Add(2 * time.Second)) {
			t.Fatalf("fired at %s", got)
		}
	default:
		t.Fatal("due waiter did not fire")
	}
	select {
	case <-late:
		t.Fatal("future waiter fired")
	default:
	}
	if f.Waiters() != 1 {
		t.Fatalf("waiters %d", f.Waiters())
	}
}

func TestWaitHonoursContext(t *testing.T) {
	f := clock.NewFake(time.Now())
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := clock.Wait(ctx, f, time.Hour); !errors.Is(err, context.Canceled) {
		t.Fatalf("err %v", err)
	}
	if err := clock.Wait(t.Context(), f, 0); err != nil {
		t.Fatalf("zero wait: %v", err)
	}
}
