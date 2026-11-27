package portal

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
)

type identity struct {
	Subject       string
	Email         string
	EmailVerified bool
	Name          string
	HostedDomain  string
	Directory     string
	Groups        []string
	Roles         []string
}

var (
	errNotAdmitted = errors.New("not admitted")
	errNoSubject   = errors.New("id token has no sub")
)

func parseIdentity(raw map[string]json.RawMessage, groupsClaim string) (identity, error) {
	var id identity
	str := func(key string) string {
		var s string
		_ = json.Unmarshal(raw[key], &s)
		return s
	}
	id.Subject = str("sub")
	if id.Subject == "" {
		return identity{}, errNoSubject
	}
	id.Email = strings.ToLower(strings.TrimSpace(str("email")))
	id.Name = str("name")
	id.HostedDomain = strings.ToLower(str("hd"))
	id.Directory = str("tid")
	var verified any
	_ = json.Unmarshal(raw["email_verified"], &verified)
	switch v := verified.(type) {
	case bool:
		id.EmailVerified = v
	case string:
		id.EmailVerified = v == "true"
	}
	if groupsClaim == "" {
		groupsClaim = "groups"
	}
	id.Groups = stringList(raw[groupsClaim])
	id.Roles = stringList(raw["roles"])
	return id, nil
}

func stringList(raw json.RawMessage) []string {
	var list []string
	if json.Unmarshal(raw, &list) == nil {
		return list
	}
	var one string
	if json.Unmarshal(raw, &one) == nil && one != "" {
		return []string{one}
	}
	return nil
}

func (id identity) verifiedEmail() (string, bool) {
	return id.Email, id.Email != "" && id.EmailVerified
}

func containsFold(list []string, v string) bool {
	return slices.ContainsFunc(list, func(s string) bool { return strings.EqualFold(s, v) })
}

func intersects(a, b []string) bool {
	return slices.ContainsFunc(a, func(s string) bool { return slices.Contains(b, s) })
}

func (p ProviderConfig) admit(id identity) (Role, error) {
	email, emailOK := id.verifiedEmail()
	admitted := false
	switch p.Preset {
	case Microsoft:
		if id.Directory != p.Directory {
			return "", fmt.Errorf("%w: token tid %q is not directory %q", errNotAdmitted, id.Directory, p.Directory)
		}
		admitted = intersects(p.AllowGroups, append(slices.Clone(id.Groups), id.Roles...))
	case Google:
		if emailOK && containsFold(p.DenyEmails, email) {
			return "", fmt.Errorf("%w: %s is denied", errNotAdmitted, email)
		}
		admitted = emailOK && containsFold(p.AllowEmails, email) ||
			id.HostedDomain != "" && containsFold(p.AllowDomains, id.HostedDomain)
	default:
		if emailOK && containsFold(p.DenyEmails, email) {
			return "", fmt.Errorf("%w: %s is denied", errNotAdmitted, email)
		}
		_, domain, _ := strings.Cut(email, "@")
		admitted = emailOK && (containsFold(p.AllowEmails, email) || containsFold(p.AllowDomains, domain)) ||
			intersects(p.AllowGroups, id.Groups)
	}
	if !admitted {
		return "", fmt.Errorf("%w: no allow rule matched", errNotAdmitted)
	}
	if p.isAdmin(id) {
		return RoleAdmin, nil
	}
	return RoleUser, nil
}

func (p ProviderConfig) isAdmin(id identity) bool {
	email, emailOK := id.verifiedEmail()
	switch p.Preset {
	case Microsoft:
		role := p.AdminRole
		if role == "" {
			role = "loftbox.admin"
		}
		return slices.Contains(id.Roles, role)
	case Generic:
		return intersects(p.AdminGroups, id.Groups)
	}
	return emailOK && containsFold(p.Admins, email)
}
