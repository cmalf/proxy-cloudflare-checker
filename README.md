# proxy-cloudflare-checker

Check whether your proxies can reach a Cloudflare-protected site,
from a local web UI with live-streamed results.

Paste a proxy list (`protocol://username:password@ip:port`, HTTP or
SOCKS), set the target URL and timeout, and watch active vs failed
proxies fill in. Leave the list blank to test your local connection.

## Usage

```bash
git clone https://github.com/cmalf/proxy-cloudflare-checker.git
cd proxy-cloudflare-checker
npm install
npm start
```

Then open http://localhost:8701/

Notes:

- HTTP 403 usually means the proxy cannot pass Cloudflare protection.
- HTTP 400 usually means bad proxy credentials or configuration.
- Checks run 20 at a time, up to 500 proxies per run.
