#pragma once

#include <chrono>
#include <string>

// Short-lived permission to join, handed to players in place of the server's auth token.
//
//   v1.<expiry, unix seconds>.<random hex>.<HMAC-SHA256 of everything before the last dot, hex>
//
// Anyone holding the secret can issue one without asking the server (tools/issue_join_token.py).
struct JoinToken {
  std::string token;
  std::chrono::system_clock::time_point expires_at;
};

enum class JoinTokenStatus { Valid, Malformed, BadSignature, Expired };

// False in builds without OpenSSL: no token is ever issued or accepted.
bool JoinTokensAvailable();
JoinToken IssueJoinToken(const std::string &secret, std::chrono::seconds ttl,
                         std::chrono::system_clock::time_point now);
JoinTokenStatus CheckJoinToken(const std::string &token, const std::string &secret,
                               std::chrono::system_clock::time_point now);
// A secret for servers that were not given one. Tokens then stop working when the server restarts.
std::string RandomJoinSecret();
