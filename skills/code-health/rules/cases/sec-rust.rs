// Rule tests for sec-rust.yaml (opengrep scan --test). T-20261204-1687: the product bench graded fd with no
// security check for Rust.
use std::process::Command;

async fn sql_cases(pool: &PgPool, conn: &Connection, id: &str, table: &str) {
    // ruleid: sec-sql-string-concat
    sqlx::query(&format!("SELECT * FROM users WHERE id = '{}'", id)).fetch_all(pool).await;
    // ruleid: sec-sql-string-concat
    conn.execute(&format!("DELETE FROM users WHERE id = {}", id), []);
    let q = format!("SELECT * FROM {}", table);
    // ruleid: sec-sql-string-concat
    sqlx::query_as::<_, User>(&q).fetch_all(pool).await;
    // ruleid: sec-sql-string-concat
    diesel::sql_query(format!("SELECT * FROM {}", table));
    // ok: sec-sql-string-concat
    sqlx::query("SELECT * FROM users WHERE id = $1").bind(id).fetch_all(pool).await;
    // ok: sec-sql-string-concat
    conn.execute("DELETE FROM users WHERE id = ?1", [id]);
    // ok: sec-sql-string-concat
    println!("{}", format!("id {}", id));
}

fn shell_cases(name: &str) {
    // ruleid: sec-shell-injection
    Command::new("sh").arg("-c").arg(format!("ls {}", name)).output();
    // ruleid: sec-shell-injection
    Command::new("/bin/bash").args(["-c", &format!("grep {} log", name)]).output();
    // ok: sec-shell-injection
    Command::new("sh").arg("-c").arg("ls -la").output();
    // ok: sec-shell-injection
    Command::new("ls").arg(name).output();
}

fn tls_cases() {
    // ruleid: sec-tls-verify-off
    let a = reqwest::Client::builder().danger_accept_invalid_certs(true).build();
    // ruleid: sec-tls-verify-off
    let b = TlsConnector::builder().danger_accept_invalid_hostnames(true).build();
    // ok: sec-tls-verify-off
    let c = reqwest::Client::builder().danger_accept_invalid_certs(false).build();
}

fn hash_cases(password: &str, body: &[u8]) {
    // ruleid: sec-weak-hash-password
    md5::compute(password.as_bytes());
    // ok: sec-weak-hash-password
    md5::compute(body);
    // ok: sec-weak-hash-password
    Sha256::digest(password.as_bytes());
}
