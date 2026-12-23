#include "doctest.h"

#include <chrono>
#include <string>

#include "auth.h"
#include "join_token.h"

TEST_CASE("ConstantTimeEquals compares whole strings") {
  CHECK(ConstantTimeEquals("abc", "abc"));
  CHECK_FALSE(ConstantTimeEquals("abc", "abd"));
  CHECK_FALSE(ConstantTimeEquals("abc", "abcd"));
}

#ifdef AFPS_ENABLE_OPENSSL
namespace {
const std::string kSecret = "0123456789abcdef";
const auto kNow = std::chrono::system_clock::time_point(std::chrono::seconds(1800000000));
} // namespace

TEST_CASE("Join tokens are valid until they expire") {
  CHECK(JoinTokensAvailable());
  const auto issued = IssueJoinToken(kSecret, std::chrono::seconds(60), kNow);
  CHECK(issued.expires_at == kNow + std::chrono::seconds(60));
  CHECK(CheckJoinToken(issued.token, kSecret, kNow) == JoinTokenStatus::Valid);
  CHECK(CheckJoinToken(issued.token, kSecret, kNow + std::chrono::seconds(59)) ==
        JoinTokenStatus::Valid);
  CHECK(CheckJoinToken(issued.token, kSecret, kNow + std::chrono::seconds(60)) ==
        JoinTokenStatus::Expired);
  CHECK(IssueJoinToken(kSecret, std::chrono::seconds(60), kNow).token != issued.token);
}

TEST_CASE("Join tokens cannot be forged or extended") {
  const auto issued = IssueJoinToken(kSecret, std::chrono::seconds(60), kNow);
  CHECK(CheckJoinToken(issued.token, "another secret!!", kNow) == JoinTokenStatus::BadSignature);
  CHECK(CheckJoinToken(issued.token, "", kNow) == JoinTokenStatus::BadSignature);
  std::string extended = issued.token;
  extended.replace(extended.find("1800000060"), 10, "1900000060");
  CHECK(CheckJoinToken(extended, kSecret, kNow) == JoinTokenStatus::BadSignature);

  for (const std::string &bad :
       {std::string(), std::string("devtoken"), std::string("v1."), std::string("v1.1.2"),
        std::string("v1.") + std::string(64, 'a'), std::string("v1.5.") + std::string(64, 'a'),
        std::string("v1.") + std::string(500, '1'), issued.token.substr(0, issued.token.size() - 1)}) {
    CHECK(CheckJoinToken(bad, kSecret, kNow) == JoinTokenStatus::Malformed);
  }
}

TEST_CASE("Join tokens match tools/issue_join_token.py") {
  // HMAC-SHA256 of "v1.1800000060.00" under kSecret, computed with Python's hmac module.
  const std::string token = "v1.1800000060.00.119f06a2070fc19872e5d7e656f45d2791c851352f586eb9174c6733a6b59da5";
  CHECK(CheckJoinToken(token, kSecret, kNow) == JoinTokenStatus::Valid);
  // Correctly signed, but not a number.
  CHECK(CheckJoinToken("v1.soon.00.cbf069791cd4291fa685ceecf277ad9b16efe69ad15fb4c65317d7ad75a8685c", kSecret, kNow) == JoinTokenStatus::Malformed);
}

TEST_CASE("Players may join with the auth token or a join token") {
  const auto issued = IssueJoinToken(kSecret, std::chrono::seconds(60), kNow);
  CHECK(ValidateJoinAuth("Bearer longlived", "longlived", kSecret, kNow).ok);
  CHECK(ValidateJoinAuth("Bearer " + issued.token, "longlived", kSecret, kNow).ok);
  CHECK(ValidateJoinAuth("Bearer " + issued.token, "longlived", kSecret,
                         kNow + std::chrono::hours(1))
            .code == "join_token_expired");
  CHECK(ValidateJoinAuth("Bearer guess", "longlived", kSecret, kNow).code == "invalid_token");
  CHECK(ValidateJoinAuth("", "longlived", kSecret, kNow).code == "missing_auth");
}

TEST_CASE("Random join secrets are long and differ") {
  CHECK(RandomJoinSecret().size() == 64);
  CHECK(RandomJoinSecret() != RandomJoinSecret());
}
#endif
