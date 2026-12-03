# Authentication

## Business API authentication

Send four headers on every request:

| Header | Value |
|---|---|
| `X-Auth-Client` | Your client ID |
| `X-Auth-Timestamp` | Current Unix time in seconds |
| `X-Auth-Nonce` | 16 random bytes, hex-encoded |
| `X-Auth-Signature` | Hex HMAC-SHA256 of `CLIENT_ID:TIMESTAMP:NONCE:BODY`, keyed with your client secret |

`BODY` is the exact request body string you send, byte for byte, or an empty string when there's no body. Serialize the body once and use that same string for signing and sending.

Each example signs a `GET` with an empty body and a `POST` with a JSON body, then prints both responses.

### Node.js

Node.js 18 or later, as an ES module.

<!-- snippet: tests/snippets/auth.mjs -->
```javascript
import crypto from "node:crypto";

const CLIENT_ID = process.env.BITNOB_CLIENT_ID;
const CLIENT_SECRET = process.env.BITNOB_CLIENT_SECRET;
const BASE_URL = "https://api.bitnob.com";

function signedHeaders(body = "") {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = crypto.randomBytes(16).toString("hex");
  const signature = crypto
    .createHmac("sha256", CLIENT_SECRET)
    .update(`${CLIENT_ID}:${timestamp}:${nonce}:${body}`)
    .digest("hex");
  return {
    "X-Auth-Client": CLIENT_ID,
    "X-Auth-Timestamp": timestamp,
    "X-Auth-Nonce": nonce,
    "X-Auth-Signature": signature,
    "Content-Type": "application/json",
  };
}

async function bitnob(method, path, payload) {
  // Serialize once. Sign and send the same string.
  const body = payload === undefined ? "" : JSON.stringify(payload);
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: signedHeaders(body),
    body: body || undefined,
  });
  // A gateway or proxy error can be an HTML page. Keep the status.
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${method} ${path} returned ${res.status} that isn't JSON`);
  }
}

// GET: sign an empty body.
console.log(JSON.stringify(await bitnob("GET", "/api/whoami")));

// POST: sign the exact JSON string you send.
const result = await bitnob("POST", "/api/addresses/validate", {
  address: "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx",
  chain: "bitcoin",
});
console.log(JSON.stringify(result));
```

### Python

Uses `requests`. Pass the body with `data=`, not `json=`, so the bytes you send are the bytes you signed.

<!-- snippet: tests/snippets/auth.py -->
```python
import hashlib
import hmac
import json
import os
import secrets
import time

import requests

CLIENT_ID = os.environ["BITNOB_CLIENT_ID"]
CLIENT_SECRET = os.environ["BITNOB_CLIENT_SECRET"]
BASE_URL = "https://api.bitnob.com"


def signed_headers(body: str = "") -> dict:
    timestamp = str(int(time.time()))
    nonce = secrets.token_hex(16)
    message = f"{CLIENT_ID}:{timestamp}:{nonce}:{body}"
    signature = hmac.new(CLIENT_SECRET.encode(), message.encode(), hashlib.sha256).hexdigest()
    return {
        "X-Auth-Client": CLIENT_ID,
        "X-Auth-Timestamp": timestamp,
        "X-Auth-Nonce": nonce,
        "X-Auth-Signature": signature,
        "Content-Type": "application/json",
    }


def bitnob(method: str, path: str, payload=None) -> dict:
    # Serialize once. Sign and send the same string. Don't pass json= to
    # requests: it serializes the body again, and the signature won't match.
    body = "" if payload is None else json.dumps(payload)
    res = requests.request(
        method,
        f"{BASE_URL}{path}",
        headers=signed_headers(body),
        data=body.encode() if body else None,
        timeout=30,
    )
    # A gateway or proxy error can be an HTML page. Keep the status.
    try:
        return res.json()
    except ValueError:
        raise RuntimeError(f"{method} {path} returned {res.status_code} that isn't JSON") from None


# GET: sign an empty body.
print(json.dumps(bitnob("GET", "/api/whoami")))

# POST: sign the exact JSON string you send.
result = bitnob("POST", "/api/addresses/validate", {
    "address": "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx",
    "chain": "bitcoin",
})
print(json.dumps(result))
```

### Go

Standard library only.

<!-- snippet: tests/snippets/auth.go -->
```go
package main

import (
	"bytes"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"time"
)

const baseURL = "https://api.bitnob.com"

func signedHeaders(body string) http.Header {
	clientID := os.Getenv("BITNOB_CLIENT_ID")
	timestamp := strconv.FormatInt(time.Now().Unix(), 10)
	nonceBytes := make([]byte, 16)
	if _, err := rand.Read(nonceBytes); err != nil {
		panic(err)
	}
	nonce := hex.EncodeToString(nonceBytes)

	mac := hmac.New(sha256.New, []byte(os.Getenv("BITNOB_CLIENT_SECRET")))
	mac.Write([]byte(clientID + ":" + timestamp + ":" + nonce + ":" + body))

	h := http.Header{}
	h.Set("X-Auth-Client", clientID)
	h.Set("X-Auth-Timestamp", timestamp)
	h.Set("X-Auth-Nonce", nonce)
	h.Set("X-Auth-Signature", hex.EncodeToString(mac.Sum(nil)))
	h.Set("Content-Type", "application/json")
	return h
}

func bitnob(method, path string, payload any) (string, error) {
	// Serialize once. Sign and send the same bytes.
	body := ""
	if payload != nil {
		b, err := json.Marshal(payload)
		if err != nil {
			return "", err
		}
		body = string(b)
	}
	req, err := http.NewRequest(method, baseURL+path, bytes.NewBufferString(body))
	if err != nil {
		return "", err
	}
	req.Header = signedHeaders(body)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	out, err := io.ReadAll(res.Body)
	return string(out), err
}

func main() {
	// GET: sign an empty body.
	whoami, err := bitnob("GET", "/api/whoami", nil)
	if err != nil {
		panic(err)
	}
	fmt.Println(whoami)

	// POST: sign the exact JSON string you send.
	result, err := bitnob("POST", "/api/addresses/validate", map[string]string{
		"address": "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx",
		"chain":   "bitcoin",
	})
	if err != nil {
		panic(err)
	}
	fmt.Println(result)
}
```

A missing header, a signature that doesn't match, or a timestamp more than about 5 minutes from the server clock returns `401` `UNAUTHORIZED`.

### Sandbox and production

Sandbox and production share the base URL. The credentials you sign with select the environment. Call `GET /api/whoami` to check: `data.environment` is `sandbox` for sandbox credentials. Use sandbox credentials in examples and tests, and load credentials from environment variables, never from code.

## Enterprise API authentication

Send your key in the `X-API-Key` header. A request without it returns `401` `not_authenticated`. Write requests such as `POST /transactions` also need an `Idempotency-Key` header with a unique value, such as a UUID. Without it they fail with `400` `idempotency_key_required` before anything happens. `GET /me` returns the key's organization and scopes.
