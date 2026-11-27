package tenant

import (
	"crypto/sha256"
	"encoding/base32"
	"fmt"
	"regexp"
	"strings"
)

type ID string

var pattern = regexp.MustCompile(`^t_[a-z2-7]{16}$`)

func Derive(issuer, subject string) ID {
	sum := sha256.Sum256([]byte(issuer + "\x00" + subject))
	return ID("t_" + strings.ToLower(base32.StdEncoding.EncodeToString(sum[:]))[:16])
}

func Parse(s string) (ID, error) {
	if !pattern.MatchString(s) {
		return "", fmt.Errorf("invalid tenant id %q", s)
	}
	return ID(s), nil
}

func (id ID) String() string { return string(id) }

func (id *ID) UnmarshalText(b []byte) error {
	if len(b) == 0 {
		*id = ""
		return nil
	}
	parsed, err := Parse(string(b))
	if err != nil {
		return err
	}
	*id = parsed
	return nil
}

func (id ID) KeyName() string { return "loft-" + string(id) }
