#include "auth.h"

#include "join_token.h"

#include <string>

bool ConstantTimeEquals(const std::string &a, const std::string &b) {
  if (a.size() != b.size()) {
    return false;
  }
  unsigned char difference = 0;
  for (size_t i = 0; i < a.size(); ++i) {
    difference = static_cast<unsigned char>(difference | (a[i] ^ b[i]));
  }
  return difference == 0;
}

AuthResult ValidateBearerAuth(const std::string &header, const std::string &expected_token) {
  if (expected_token.empty()) {
    return {true, "", ""};
  }

  if (header.empty()) {
    return {false, "missing_auth", "Missing Authorization header"};
  }

  constexpr const char *kBearerPrefix = "Bearer ";
  if (header.rfind(kBearerPrefix, 0) != 0) {
    return {false, "invalid_auth_scheme", "Authorization must use Bearer scheme"};
  }

  const std::string token = header.substr(std::string(kBearerPrefix).size());
  if (token.empty()) {
    return {false, "missing_token", "Authorization header missing token"};
  }

  if (!ConstantTimeEquals(token, expected_token)) {
    return {false, "invalid_token", "Authorization token mismatch"};
  }

  return {true, "", ""};
}

AuthResult ValidateJoinAuth(const std::string &header, const std::string &auth_token,
                            const std::string &join_secret,
                            std::chrono::system_clock::time_point now) {
  const auto direct = ValidateBearerAuth(header, auth_token);
  if (direct.ok || direct.code != "invalid_token") {
    return direct;
  }
  const std::string token = header.substr(std::string("Bearer ").size());
  switch (CheckJoinToken(token, join_secret, now)) {
  case JoinTokenStatus::Valid:
    return {true, "", ""};
  case JoinTokenStatus::Expired:
    return {false, "join_token_expired", "This join link has expired"};
  case JoinTokenStatus::Malformed:
  case JoinTokenStatus::BadSignature:
    break;
  }
  return direct;
}
