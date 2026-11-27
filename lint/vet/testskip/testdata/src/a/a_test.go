package a

import "testing"

func TestF(t *testing.T) {
	if testing.Short() { // want "testing Short"
		t.Skip("slow") // want "Skip:"
	}
	t.Skipf("x") // want "Skipf"
	t.SkipNow() // want "SkipNow"
	var tb testing.TB = t
	tb.Skip() // want "Skip:"
	t.Log("ok")
}

func BenchmarkF(b *testing.B) { b.Skip() } // want "Skip"
