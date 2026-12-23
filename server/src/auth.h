#pragma once

#include <chrono>
#include <string>

struct AuthResult {
  bool ok = false;
  std::string code;
  std::string message;
};

// Takes the same time wherever two strings of equal length differ.
bool ConstantTimeEquals(const std::string &a, const std::string &b);
AuthResult ValidateBearerAuth(const std::string &header, const std::string &expected_token);
// Accepts the server's auth token or a join token signed with join_secret.
AuthResult ValidateJoinAuth(const std::string &header, const std::string &auth_token,
                            const std::string &join_secret,
                            std::chrono::system_clock::time_point now);
