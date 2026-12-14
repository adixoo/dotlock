//! Turns pasted `.env` text into (name, value) pairs and guesses each pair's source and kind.

/// Name prefixes that frameworks expose to the browser: such values are config, not secrets.
const PUBLIC_PREFIXES: [&str; 5] = ["NEXT_PUBLIC_", "VITE_", "REACT_APP_", "PUBLIC_", "EXPO_PUBLIC_"];

/// Name tokens that mark a value as a secret.
const SECRET_TOKENS: [&str; 10] = [
    "KEY",
    "SECRET",
    "TOKEN",
    "PASSWORD",
    "PASS",
    "PWD",
    "PRIVATE",
    "CREDENTIALS",
    "DSN",
    "SALT",
];

/// (group, name tokens, value hints). First match wins, so specific providers come before generic ones.
const SOURCES: &[(&str, &[&str], &[&str])] = &[
    ("Supabase", &["SUPABASE"], &[".supabase.co"]),
    ("Redis", &["REDIS", "UPSTASH", "KV"], &["redis://", "rediss://"]),
    ("Stripe", &["STRIPE"], &["sk_live_", "sk_test_", "pk_live_", "pk_test_"]),
    ("OpenAI", &["OPENAI"], &[]),
    ("Anthropic", &["ANTHROPIC", "CLAUDE"], &["sk-ant-"]),
    ("Firebase", &["FIREBASE"], &[]),
    ("AWS", &["AWS", "S3"], &[]),
    ("Google", &["GOOGLE", "GCP", "GEMINI"], &[]),
    ("GitHub", &["GITHUB", "GH"], &["ghp_", "github_pat_"]),
    ("Clerk", &["CLERK"], &[]),
    ("Resend", &["RESEND"], &["re_"]),
    ("Sentry", &["SENTRY"], &[".sentry.io"]),
    ("Vercel", &["VERCEL"], &[]),
    ("MongoDB", &["MONGO", "MONGODB"], &["mongodb://", "mongodb+srv://"]),
    (
        "Database",
        &["DATABASE", "DB", "POSTGRES", "PG", "MYSQL", "PRISMA"],
        &["postgres://", "postgresql://", "mysql://"],
    ),
    ("Auth", &["AUTH", "NEXTAUTH", "JWT", "SESSION", "OAUTH"], &[]),
];

pub const DEFAULT_GROUP: &str = "General";

#[derive(Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct ParsedEnv {
    pub name: String,
    pub value: String,
    /// Guessed by [`is_secret`] when parsed; the add form lets the user override it.
    pub secret: bool,
}

/// Parses `.env` text. Returns the pairs and the number of non-empty, non-comment lines it could not read.
/// shortcut: multi-line quoted values are not supported, add if someone pastes PEM keys.
pub fn parse(text: &str) -> (Vec<ParsedEnv>, usize) {
    let mut out = Vec::new();
    let mut skipped = 0;
    for line in text.lines().map(str::trim) {
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let line = line.strip_prefix("export ").unwrap_or(line);
        let Some((name, raw)) = line.split_once('=') else {
            skipped += 1;
            continue;
        };
        let name = name.trim();
        if !is_valid_name(name) {
            skipped += 1;
            continue;
        }
        let value = unquote(raw.trim());
        out.push(ParsedEnv {
            secret: is_secret(name, &value),
            name: name.to_string(),
            value,
        });
    }
    (out, skipped)
}

pub fn is_valid_name(name: &str) -> bool {
    let mut chars = name.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-')
}

/// Strips matching quotes; for unquoted values drops a trailing ` # comment`.
fn unquote(raw: &str) -> String {
    for q in ['"', '\'', '`'] {
        if raw.len() >= 2 && raw.starts_with(q) && raw.ends_with(q) {
            let inner = &raw[1..raw.len() - 1];
            return if q == '"' {
                inner.replace("\\n", "\n").replace("\\\"", "\"")
            } else {
                inner.to_string()
            };
        }
    }
    raw.split(" #").next().unwrap_or("").trim_end().to_string()
}

fn tokens(name: &str) -> Vec<String> {
    name.to_ascii_uppercase()
        .split(['_', '.', '-'])
        .filter(|t| !t.is_empty())
        .map(String::from)
        .collect()
}

/// Guesses which service an env belongs to, from its name first, then from its value.
pub fn source_of(name: &str, value: &str) -> &'static str {
    let toks = tokens(name);
    let value = value.to_ascii_lowercase();
    SOURCES
        .iter()
        .find(|(_, names, _)| names.iter().any(|n| toks.iter().any(|t| t == n)))
        .or_else(|| {
            SOURCES
                .iter()
                .find(|(_, _, hints)| hints.iter().any(|h| value.contains(h)))
        })
        .map_or(DEFAULT_GROUP, |(group, _, _)| group)
}

/// True when the value should be treated as a secret rather than plain config.
pub fn is_secret(name: &str, value: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    if PUBLIC_PREFIXES.iter().any(|p| upper.starts_with(p)) {
        return false;
    }
    let has_url_password = value.split_once("://").is_some_and(|(_, rest)| {
        rest.split('/')
            .next()
            .unwrap_or("")
            .split_once('@')
            .is_some_and(|(auth, _)| auth.contains(':'))
    });
    has_url_password || tokens(name).iter().any(|t| SECRET_TOKENS.contains(&t.as_str()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_common_env_syntax() {
        let text = "# comment\n\nexport A=1\nB = \"two words\"\nC='x#y'\nD=plain # note\nnot a line\n1BAD=x\nE=\n";
        let (envs, skipped) = parse(text);
        let pairs: Vec<_> = envs.iter().map(|e| (e.name.as_str(), e.value.as_str())).collect();
        assert!(envs.iter().all(|e| !e.secret));
        assert_eq!(
            pairs,
            [("A", "1"), ("B", "two words"), ("C", "x#y"), ("D", "plain"), ("E", "")]
        );
        assert_eq!(skipped, 2);
    }

    #[test]
    fn value_with_equals_sign_is_kept_whole() {
        let (envs, _) = parse("URL=postgres://u:p@h/db?sslmode=require&a=b");
        assert_eq!(envs[0].value, "postgres://u:p@h/db?sslmode=require&a=b");
    }

    #[test]
    fn groups_by_name_then_value() {
        assert_eq!(
            source_of("NEXT_PUBLIC_SUPABASE_URL", "https://x.supabase.co"),
            "Supabase"
        );
        assert_eq!(source_of("REDIS_URL", ""), "Redis");
        assert_eq!(source_of("CACHE_URL", "rediss://default:pw@host:6379"), "Redis");
        assert_eq!(source_of("DATABASE_URL", "postgresql://u:p@h/db"), "Database");
        assert_eq!(source_of("PORT", "3000"), DEFAULT_GROUP);
        // a token must match whole, so DBX is not DB
        assert_eq!(source_of("DBX_MODE", "on"), DEFAULT_GROUP);
    }

    #[test]
    fn classifies_secrets() {
        assert!(is_secret("SUPABASE_SERVICE_ROLE_KEY", "x"));
        assert!(is_secret("STRIPE_SECRET", "x"));
        assert!(is_secret("DATABASE_URL", "postgres://user:pw@host/db"));
        assert!(!is_secret("NEXT_PUBLIC_SUPABASE_ANON_KEY", "x"));
        assert!(!is_secret("REDIS_URL", "redis://host:6379"));
        assert!(!is_secret("PORT", "3000"));
    }
}
