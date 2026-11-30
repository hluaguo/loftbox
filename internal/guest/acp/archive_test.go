package acp_test

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"loftbox/internal/guest/acp"
	"loftbox/internal/guest/setup"
	"loftbox/internal/shared/sessionarchive"
	"loftbox/internal/shared/tenant"
)

func TestSessionArchiveCapturesNativeHistoryWithoutOpeningATask(t *testing.T) {
	dir := t.TempDir()
	peer := startFakeAgent(t, filepath.Join(shortSockDir(t), "agent.sock"), true)
	peer.listHook = func(p acp.ListSessionsParams) (acp.ListSessionsResult, *acp.RPCError) {
		return acp.ListSessionsResult{Sessions: []acp.SessionInfo{{SessionID: "saved", Cwd: p.Cwd, Title: "Saved"}}}, nil
	}
	peer.history = []json.RawMessage{json.RawMessage(`{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Native history"}}`)}
	mgr, store := newTestManagerAt(t, dir, []setup.RuntimeAgent{{Name: "claude", Label: "Claude", Socket: peer.sock, SignIn: "gateway"}}, nil, nil)
	now := time.Now()
	if err := store.Create(acp.SessionMeta{ID: "existing", Agent: "claude", AgentSessionID: "existing-native", Title: "Managed", Created: now, Updated: now}, nil, nil, nil); err != nil {
		t.Fatal(err)
	}
	if err := store.AppendUpdate("existing", now, json.RawMessage(`{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Managed history"}}`)); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "sessions", "corrupt.jsonl"), []byte("corrupt history\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "credential"), []byte("credential file outside sessions"), 0o600); err != nil {
		t.Fatal(err)
	}
	owner := tenant.Derive("https://issuer.test", "alice")
	var buf bytes.Buffer
	if err := mgr.WriteArchive(t.Context(), &buf, owner, true); err != nil {
		t.Fatal(err)
	}
	z, err := zip.NewReader(bytes.NewReader(buf.Bytes()), int64(buf.Len()))
	if err != nil {
		t.Fatal(err)
	}
	files := map[string][]byte{}
	for _, f := range z.File {
		r, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(r)
		_ = r.Close()
		if err != nil {
			t.Fatal(err)
		}
		files[f.Name] = data
	}
	var manifest sessionarchive.Manifest
	if err := json.Unmarshal(files[sessionarchive.ManifestName], &manifest); err != nil {
		t.Fatal(err)
	}
	if manifest.Tenant != owner || len(manifest.Sessions) != 3 || len(files) != 4 || peer.loadCount.Load() != 1 {
		t.Fatalf("backup coverage: %+v (files %d, loads %d)", manifest, len(files), peer.loadCount.Load())
	}
	for _, entry := range manifest.Sessions {
		data := files[sessionarchive.EntryName(entry.ID)]
		hash := sha256.Sum256(data)
		if int64(len(data)) != entry.Bytes || hex.EncodeToString(hash[:]) != entry.SHA256 {
			t.Fatalf("backup digest does not match %s", entry.ID)
		}
		if entry.ID == "corrupt" && entry.History != sessionarchive.HistoryUnreadable {
			t.Fatalf("corrupt entry not identified: %+v", entry)
		}
		if strings.HasPrefix(entry.ID, "native-") && (!strings.Contains(string(data), "Native history") || entry.History != sessionarchive.HistoryCaptured) {
			t.Fatalf("saved session missing imported history: %+v", entry)
		}
	}
}
