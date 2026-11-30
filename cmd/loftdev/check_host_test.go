package main

import (
	"errors"
	"net/url"
	"strings"
	"testing"

	"loftbox/internal/shared/addr"
)

func TestPortalSignInFailure(t *testing.T) {
	for _, tc := range []struct {
		url    string
		reason string
	}{
		{devPortalURL + "/?error=refused", "refused"},
		{devPortalURL + "/?error=suspended", "suspended"},
		{devPortalURL + "/?error=setup", "setup"},
		{devPortalURL + "/", ""},
		{devPortalURL + "/dex/auth?error=refused", ""},
		{devWSURL + "/?error=refused", ""},
	} {
		u, err := url.Parse(tc.url)
		if err != nil {
			t.Fatal(err)
		}
		err = portalSignInFailure(u)
		var failure *devSignInError
		if tc.reason == "" {
			if err != nil {
				t.Fatalf("%s: unexpected failure %v", tc.url, err)
			}
		} else if !errors.As(err, &failure) || failure.reason != tc.reason {
			t.Fatalf("%s: failure %v, want %q", tc.url, err, tc.reason)
		}
	}
}

func TestSlotIdentityNames(t *testing.T) {
	for _, tc := range []struct {
		slot addr.Slot
		unit string
		user string
		key  string
	}{
		{0, "microvm@slot-0.service", "loftbox-slot-0", "/var/lib/loftbox/slots/0/config/loftd.key"},
		{1, "microvm@slot-1.service", "loftbox-slot-1", "/var/lib/loftbox/slots/1/config/loftd.key"},
		{12, "microvm@slot-12.service", "loftbox-slot-12", "/var/lib/loftbox/slots/12/config/loftd.key"},
	} {
		if got := slotUnitName(tc.slot); got != tc.unit {
			t.Errorf("slotUnitName(%d) = %q, want %q", int(tc.slot), got, tc.unit)
		}
		if got := slotUserName(tc.slot); got != tc.user {
			t.Errorf("slotUserName(%d) = %q, want %q", int(tc.slot), got, tc.user)
		}
		if got := slotKeyPath(tc.slot); got != tc.key {
			t.Errorf("slotKeyPath(%d) = %q, want %q", int(tc.slot), got, tc.key)
		}
	}
}

func TestSetprivReadCommand(t *testing.T) {
	for _, tc := range []struct {
		name  string
		path  string
		user  string
		group string
		want  string
	}{
		{
			name:  "slot user",
			path:  slotKeyPath(1),
			user:  slotUserName(1),
			group: slotUserName(1),
			want: "LC_ALL=C setpriv --reuid loftbox-slot-1 --regid loftbox-slot-1 --init-groups " +
				"cat /var/lib/loftbox/slots/1/config/loftd.key 2>&1; " +
				"printf '\\n__loftbox-slot-key-exit__%d\\n' $?",
		},
		{
			name:  "shared user",
			path:  slotKeyPath(0),
			user:  slotSharedUser,
			group: slotSharedUserGID,
			want: "LC_ALL=C setpriv --reuid microvm --regid $(id -g microvm) --init-groups " +
				"cat /var/lib/loftbox/slots/0/config/loftd.key 2>&1; " +
				"printf '\\n__loftbox-slot-key-exit__%d\\n' $?",
		},
	} {
		if got := setprivReadCommand(tc.path, tc.user, tc.group); got != tc.want {
			t.Errorf("%s: setprivReadCommand = %q, want %q", tc.name, got, tc.want)
		}
	}
}

func TestSetprivReadCommandKeepsTheIdentitiesOwnGroups(t *testing.T) {
	got := setprivReadCommand(slotKeyPath(0), slotUserName(1), slotUserName(1))
	if strings.Contains(got, "--clear-groups") {
		t.Fatalf("a cleared-group identity cannot search slots/<n>, which is 2750 loftbox-portal:loftbox-vm: %q", got)
	}
	if !strings.Contains(got, "--init-groups") {
		t.Fatalf("the probe must run as the identity's real groups: %q", got)
	}
	if !strings.Contains(got, "LC_ALL=C") {
		t.Fatalf("cat's refusal must be the C-locale Permission denied: %q", got)
	}
}

func TestParseSlotUnitUser(t *testing.T) {
	for _, tc := range []struct {
		raw  string
		user string
		err  string
	}{
		{"User=loftbox-slot-1\n", "loftbox-slot-1", ""},
		{"User=microvm\n", "microvm", ""},
		{"User=\n", "", ""},
		{"", "", "no User= line"},
		{"Group=kvm\n", "", "no User= line"},
	} {
		user, err := parseSlotUnitUser(tc.raw)
		if tc.err != "" {
			if err == nil || !strings.Contains(err.Error(), tc.err) {
				t.Fatalf("parseSlotUnitUser(%q): err %v, want %q", tc.raw, err, tc.err)
			}
			continue
		}
		if err != nil || user != tc.user {
			t.Fatalf("parseSlotUnitUser(%q): user %q, err %v, want %q", tc.raw, user, err, tc.user)
		}
	}
}

func TestJudgeSlotUnitUser(t *testing.T) {
	if err := judgeSlotUnitUser(2, "User=loftbox-slot-2\n"); err != nil {
		t.Fatalf("slot user: %v", err)
	}
	for _, tc := range []struct {
		name string
		raw  string
		want []string
	}{
		{"shared user", "User=microvm\n", []string{"slot 2", "microvm@slot-2.service", `"microvm"`, `"loftbox-slot-2"`, "regressed", slotKeyPath(2)}},
		{"no user", "User=\n", []string{"slot 2", "microvm@slot-2.service", "root", "regressed"}},
		{"no property", "\n", []string{"slot 2", "microvm@slot-2.service", "no User= line"}},
	} {
		err := judgeSlotUnitUser(2, tc.raw)
		if err == nil {
			t.Fatalf("%s: judgeSlotUnitUser accepted %q", tc.name, tc.raw)
		}
		for _, needle := range tc.want {
			if !strings.Contains(err.Error(), needle) {
				t.Fatalf("%s: %q is missing %q", tc.name, err.Error(), needle)
			}
		}
	}
}

func TestParseSlotKeyRead(t *testing.T) {
	for _, tc := range []struct {
		name string
		raw  string
		read slotKeyRead
		err  string
	}{
		{"own key", "c2VjcmV0LWtleQ\n\n__loftbox-slot-key-exit__0\n", slotKeyRead{Output: "c2VjcmV0LWtleQ", Status: 0}, ""},
		{"refused", "cat: /var/lib/loftbox/slots/0/config/loftd.key: Permission denied\n\n__loftbox-slot-key-exit__1\n", slotKeyRead{Output: "cat: /var/lib/loftbox/slots/0/config/loftd.key: Permission denied", Status: 1}, ""},
		{"empty refusal", "\n__loftbox-slot-key-exit__1\n", slotKeyRead{Output: "", Status: 1}, ""},
		{"key holding the marker", "a__loftbox-slot-key-exit__b\n\n__loftbox-slot-key-exit__0\n", slotKeyRead{Output: "a__loftbox-slot-key-exit__b", Status: 0}, ""},
		{"no marker", "cat: Permission denied\n", slotKeyRead{}, "no __loftbox-slot-key-exit__ marker"},
		{"bad status", "x\n__loftbox-slot-key-exit__nope\n", slotKeyRead{}, "exit status"},
	} {
		read, err := parseSlotKeyRead(tc.raw)
		if tc.err != "" {
			if err == nil || !strings.Contains(err.Error(), tc.err) {
				t.Fatalf("%s: err %v, want %q", tc.name, err, tc.err)
			}
			continue
		}
		if err != nil || read != tc.read {
			t.Fatalf("%s: read %+v, err %v, want %+v", tc.name, read, err, tc.read)
		}
	}
}

func TestJudgeSlotKeyReadable(t *testing.T) {
	if err := judgeSlotKeyReadable(3, slotUserName(3), slotKeyRead{Output: "c2VjcmV0", Status: 0}); err != nil {
		t.Fatalf("own read: %v", err)
	}
	for _, tc := range []struct {
		name string
		read slotKeyRead
		want []string
	}{
		{"refused to its own user", slotKeyRead{Output: "cat: " + slotKeyPath(3) + ": Permission denied", Status: 1}, []string{"slot 3", "loftbox-slot-3", slotKeyPath(3), "exit 1", "Permission denied"}},
		{"empty value", slotKeyRead{Status: 0}, []string{"slot 3", "loftbox-slot-3", slotKeyPath(3), "empty"}},
	} {
		err := judgeSlotKeyReadable(3, slotUserName(3), tc.read)
		if err == nil {
			t.Fatalf("%s: judgeSlotKeyReadable accepted %+v", tc.name, tc.read)
		}
		for _, needle := range tc.want {
			if !strings.Contains(err.Error(), needle) {
				t.Fatalf("%s: %q is missing %q", tc.name, err.Error(), needle)
			}
		}
	}
}

func TestJudgeSlotKeyRefused(t *testing.T) {
	refused := slotKeyRead{Output: "cat: " + slotKeyPath(0) + ": Permission denied", Status: 1}
	if err := judgeSlotKeyRefused(0, "slot 1 (loftbox-slot-1)", refused); err != nil {
		t.Fatalf("refused read: %v", err)
	}
	for _, tc := range []struct {
		name   string
		reader string
		read   slotKeyRead
		want   []string
	}{
		{"read by another slot", "slot 1 (loftbox-slot-1)", slotKeyRead{Output: "c2VjcmV0", Status: 0}, []string{"slot 1 (loftbox-slot-1) read slot 0's key", slotKeyPath(0), "regressed"}},
		{"read by the shared user", "the shared microvm user (microvm)", slotKeyRead{Output: "c2VjcmV0", Status: 0}, []string{"the shared microvm user (microvm) read slot 0's key", slotKeyPath(0), "regressed"}},
		{"empty refusal", "slot 1 (loftbox-slot-1)", slotKeyRead{Status: 1}, []string{"slot 1 (loftbox-slot-1)", slotKeyPath(0), "empty read"}},
		{"not a permission error", "the shared microvm user (microvm)", slotKeyRead{Output: "setpriv: failed to execute cat: No such file or directory", Status: 1}, []string{"the shared microvm user (microvm)", slotKeyPath(0), "could not be shown to be refused", "No such file or directory"}},
	} {
		err := judgeSlotKeyRefused(0, tc.reader, tc.read)
		if err == nil {
			t.Fatalf("%s: judgeSlotKeyRefused accepted %+v", tc.name, tc.read)
		}
		for _, needle := range tc.want {
			if !strings.Contains(err.Error(), needle) {
				t.Fatalf("%s: %q is missing %q", tc.name, err.Error(), needle)
			}
		}
	}
}
