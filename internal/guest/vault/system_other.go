//go:build !linux

package vault

import "errors"

func NewSystem() (System, error) {
	return nil, errors.New("the vault helper needs Linux")
}
