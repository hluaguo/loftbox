package portal

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"

	"github.com/coreos/go-oidc/v3/oidc"

	"loftbox/internal/shared/secret"
)

type oidcProvider struct {
	name     string
	cfg      ProviderConfig
	secret   secret.Value
	client   *http.Client
	redirect string

	mu       sync.Mutex
	provider *oidc.Provider
}

func (p *oidcProvider) discover(ctx context.Context) (*oidc.Provider, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.provider != nil {
		return p.provider, nil
	}
	prov, err := oidc.NewProvider(oidc.ClientContext(ctx, p.client), p.cfg.issuer())
	if err != nil {
		return nil, fmt.Errorf("discover %s: %w", p.name, err)
	}
	p.provider = prov
	return prov, nil
}

type pendingLogin struct {
	provider string
	nonce    string
	verifier string
}

func challenge(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func (p *oidcProvider) authURL(ctx context.Context, state string, login pendingLogin) (string, error) {
	prov, err := p.discover(ctx)
	if err != nil {
		return "", err
	}
	u, err := url.Parse(prov.Endpoint().AuthURL)
	if err != nil {
		return "", fmt.Errorf("auth url: %w", err)
	}
	q := u.Query()
	q.Set("response_type", "code")
	q.Set("client_id", p.cfg.ClientID)
	q.Set("redirect_uri", p.redirect)
	q.Set("scope", "openid email profile")
	q.Set("state", state)
	q.Set("nonce", login.nonce)
	q.Set("code_challenge", challenge(login.verifier))
	q.Set("code_challenge_method", "S256")
	u.RawQuery = q.Encode()
	return u.String(), nil
}

type tokenResponse struct {
	IDToken string `json:"id_token"`
	Error   string `json:"error"`
}

func (p *oidcProvider) exchange(ctx context.Context, code string, login pendingLogin) (map[string]json.RawMessage, error) {
	prov, err := p.discover(ctx)
	if err != nil {
		return nil, err
	}
	form := url.Values{
		"grant_type":    {"authorization_code"},
		"code":          {code},
		"redirect_uri":  {p.redirect},
		"code_verifier": {login.verifier},
		"client_id":     {p.cfg.ClientID},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, prov.Endpoint().TokenURL, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, fmt.Errorf("token request: %w", err)
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	p.secret.SetBasicAuth(req.Header, p.cfg.ClientID)
	resp, err := p.client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("token exchange: %w", err)
	}
	defer resp.Body.Close()
	var tok tokenResponse
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&tok); err != nil {
		return nil, fmt.Errorf("token response: %w", err)
	}
	if resp.StatusCode != http.StatusOK || tok.IDToken == "" {
		return nil, fmt.Errorf("token exchange: %d %s", resp.StatusCode, tok.Error)
	}
	idToken, err := prov.Verifier(&oidc.Config{ClientID: p.cfg.ClientID}).Verify(ctx, tok.IDToken)
	if err != nil {
		return nil, fmt.Errorf("verify id token: %w", err)
	}
	if idToken.Nonce == "" || idToken.Nonce != login.nonce {
		return nil, errors.New("id token nonce mismatch")
	}
	var raw map[string]json.RawMessage
	if err := idToken.Claims(&raw); err != nil {
		return nil, fmt.Errorf("id token claims: %w", err)
	}
	return raw, nil
}
