# Single-user auth with one API token; plaintext credentials via environment only

Serve mode has one user (username, nickname, password) and exactly one API token for CLI remote mode. Password and token are plaintext in environment/command line by explicit decision; they must never land in Vault files. Loopback without auth is allowed only for direct loopback requests; forwarded/proxied requests require auth unless trust-proxy is explicitly enabled. Sessions use CSPRNG ids with expiry; login is rate-limited; Host/Origin checks prevent DNS rebinding.
