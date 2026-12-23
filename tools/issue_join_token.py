#!/usr/bin/env python3
"""Issue a join token, or a whole invite link, without asking the game server.

The secret is the server's --join-secret. Prefer AFPS_JOIN_SECRET over --secret, which other users
of the machine can see in the process list.
"""
import argparse
import hashlib
import hmac
import os
import secrets
import time


def issue(secret: str, ttl: int, now: float) -> str:
    body = f"v1.{int(now) + ttl}.{secrets.token_hex(8)}"
    return f"{body}.{hmac.new(secret.encode(), body.encode(), hashlib.sha256).hexdigest()}"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--secret", default=os.environ.get("AFPS_JOIN_SECRET"), help="default: $AFPS_JOIN_SECRET")
    parser.add_argument("--ttl", type=int, default=3600, help="seconds the token stays valid (default: 3600)")
    parser.add_argument("--url", help="page to link to; prints an invite link instead of the bare token")
    args = parser.parse_args()
    if not args.secret or len(args.secret) < 16:
        parser.error("the secret must have at least 16 characters")
    if args.ttl <= 0:
        parser.error("--ttl must be positive")
    token = issue(args.secret, args.ttl, time.time())
    print(f"{args.url.split('#')[0]}#join={token}" if args.url else token)


if __name__ == "__main__":
    main()
