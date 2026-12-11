pub const TOKEN_BYTES: usize = 32;
#[allow(dead_code)]
pub const TOKEN_HEX_LEN: usize = TOKEN_BYTES * 2;

const HEX_DIGITS: &[u8; 16] = b"0123456789abcdef";

pub fn generate_token() -> String {
    let bytes: [u8; TOKEN_BYTES] = rand::random();
    let mut hex = String::with_capacity(TOKEN_BYTES * 2);
    for byte in bytes {
        hex.push(HEX_DIGITS[(byte >> 4) as usize] as char);
        hex.push(HEX_DIGITS[(byte & 0x0f) as usize] as char);
    }
    hex
}

pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    let max_len = a.len().max(b.len());
    let mut diff: u8 = if a.len() == b.len() { 0 } else { 1 };
    for i in 0..max_len {
        let x = a.get(i).copied().unwrap_or(0);
        let y = b.get(i).copied().unwrap_or(0);
        diff |= std::hint::black_box(x ^ y);
    }
    std::hint::black_box(diff) == 0
}

pub fn verify_authorization_header(header_value: Option<&str>, expected_token: &str) -> bool {
    if expected_token.is_empty() {
        return false;
    }
    let Some(raw) = header_value else {
        return false;
    };
    let Some(provided) = raw.strip_prefix("Bearer ") else {
        return false;
    };
    constant_time_eq(provided.as_bytes(), expected_token.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generated_tokens_are_64_hex_chars_and_unique() {
        let t1 = generate_token();
        let t2 = generate_token();
        assert_eq!(t1.len(), TOKEN_HEX_LEN);
        assert_eq!(t2.len(), TOKEN_HEX_LEN);
        assert!(t1.bytes().all(|b| b.is_ascii_hexdigit()));
        assert!(t2.bytes().all(|b| b.is_ascii_hexdigit()));
        assert_ne!(t1, t2, "each generated token must be unique");
    }

    #[test]
    fn constant_time_eq_matches_identical_slices_and_rejects_differences() {
        assert!(constant_time_eq(b"abcdef012345", b"abcdef012345"));
        assert!(constant_time_eq(b"", b""));
        assert!(!constant_time_eq(b"abcdef012345", b"abcdef012346"));
        assert!(!constant_time_eq(b"abcdef012345", b"zbcdef012345"));
        assert!(!constant_time_eq(b"short", b"longer"));
        assert!(!constant_time_eq(b"longer", b"short"));
    }

    #[test]
    fn authorization_header_requires_exact_bearer_token() {
        let token = generate_token();
        assert!(verify_authorization_header(
            Some(&format!("Bearer {token}")),
            &token
        ));
        assert!(!verify_authorization_header(None, &token));
        assert!(!verify_authorization_header(Some(""), &token));
        assert!(!verify_authorization_header(Some(&token), &token));
        assert!(!verify_authorization_header(
            Some(&format!("Basic {token}")),
            &token
        ));
        assert!(!verify_authorization_header(
            Some(&format!("bearer {token}")),
            &token
        ));
        assert!(!verify_authorization_header(
            Some(&format!("Bearer  {token}")),
            &token
        ));
        let wrong = generate_token();
        assert!(!verify_authorization_header(
            Some(&format!("Bearer {wrong}")),
            &token
        ));
        assert!(!verify_authorization_header(Some("Bearer "), ""));
    }
}
