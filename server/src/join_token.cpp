#include "join_token.h"

#include "auth.h"

#include <charconv>
#include <cstdint>
#include <random>
#include <system_error>
#include <vector>

#ifdef AFPS_ENABLE_OPENSSL
#include <openssl/evp.h>
#include <openssl/hmac.h>
#include <openssl/rand.h>
#endif

namespace {
constexpr size_t kMaxTokenBytes = 256;
constexpr size_t kSignatureHexBytes = 64;
constexpr size_t kNonceBytes = 8;
constexpr const char *kPrefix = "v1.";

std::string ToHex(const unsigned char *data, size_t size) {
  static constexpr char kHex[] = "0123456789abcdef";
  std::string out;
  out.reserve(size * 2);
  for (size_t i = 0; i < size; ++i) {
    out.push_back(kHex[data[i] >> 4]);
    out.push_back(kHex[data[i] & 0xf]);
  }
  return out;
}

std::string RandomHex(size_t bytes) {
  std::vector<unsigned char> out(bytes);
#ifdef AFPS_ENABLE_OPENSSL
  if (RAND_bytes(out.data(), static_cast<int>(out.size())) == 1) {
    return ToHex(out.data(), out.size());
  }
#endif
  std::random_device source;
  for (auto &byte : out) {
    byte = static_cast<unsigned char>(source() & 0xffu);
  }
  return ToHex(out.data(), out.size());
}

// Empty when signing is not possible.
std::string Sign(const std::string &body, const std::string &secret) {
#ifdef AFPS_ENABLE_OPENSSL
  unsigned char digest[EVP_MAX_MD_SIZE];
  unsigned int size = 0;
  if (!secret.empty() &&
      HMAC(EVP_sha256(), secret.data(), static_cast<int>(secret.size()),
           reinterpret_cast<const unsigned char *>(body.data()), body.size(), digest, &size)) {
    return ToHex(digest, size);
  }
#else
  (void)body;
  (void)secret;
#endif
  return {};
}
} // namespace

bool JoinTokensAvailable() {
#ifdef AFPS_ENABLE_OPENSSL
  return true;
#else
  return false;
#endif
}

JoinToken IssueJoinToken(const std::string &secret, std::chrono::seconds ttl,
                         std::chrono::system_clock::time_point now) {
  const auto expires_at = std::chrono::time_point_cast<std::chrono::seconds>(now + ttl);
  const std::string body = kPrefix + std::to_string(expires_at.time_since_epoch().count()) + "." +
                           RandomHex(kNonceBytes);
  const std::string signature = Sign(body, secret);
  if (signature.empty()) {
    return {{}, expires_at};
  }
  return {body + "." + signature, expires_at};
}

JoinTokenStatus CheckJoinToken(const std::string &token, const std::string &secret,
                               std::chrono::system_clock::time_point now) {
  if (token.size() > kMaxTokenBytes || token.rfind(kPrefix, 0) != 0) {
    return JoinTokenStatus::Malformed;
  }
  const size_t expiry_start = std::char_traits<char>::length(kPrefix);
  const size_t expiry_end = token.find('.', expiry_start);
  const size_t signature_dot = token.rfind('.');
  if (expiry_end == std::string::npos || signature_dot == expiry_end ||
      token.size() - signature_dot - 1 != kSignatureHexBytes) {
    return JoinTokenStatus::Malformed;
  }
  const std::string expected = Sign(token.substr(0, signature_dot), secret);
  if (expected.empty() || !ConstantTimeEquals(token.substr(signature_dot + 1), expected)) {
    return JoinTokenStatus::BadSignature;
  }
  int64_t expiry = 0;
  const char *end = token.data() + expiry_end;
  const auto parsed = std::from_chars(token.data() + expiry_start, end, expiry);
  if (parsed.ec != std::errc{} || parsed.ptr != end) {
    return JoinTokenStatus::Malformed;
  }
  const auto now_seconds =
      std::chrono::duration_cast<std::chrono::seconds>(now.time_since_epoch()).count();
  return now_seconds < expiry ? JoinTokenStatus::Valid : JoinTokenStatus::Expired;
}

std::string RandomJoinSecret() {
  return RandomHex(32);
}
