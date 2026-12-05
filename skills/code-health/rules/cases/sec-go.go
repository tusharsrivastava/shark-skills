// Rule tests for sec-go.yaml (opengrep scan --test). T-20261204-1687: the product bench graded gin with no
// security check for Go.
package cases

import (
	"context"
	"crypto/md5"
	"crypto/sha256"
	"crypto/tls"
	"database/sql"
	"fmt"
	"html/template"
	"os/exec"
)

func sqlCases(ctx context.Context, db *sql.DB, id string, table string) {
	// ruleid: sec-sql-string-concat
	db.Query(fmt.Sprintf("SELECT * FROM users WHERE id = '%s'", id))
	// ruleid: sec-sql-string-concat
	db.ExecContext(ctx, "DELETE FROM users WHERE id = "+id)
	q := fmt.Sprintf("SELECT * FROM %s", table)
	// ruleid: sec-sql-string-concat
	db.QueryRow(q)
	// ok: sec-sql-string-concat
	db.Query("SELECT * FROM users WHERE id = $1", id)
	// ok: sec-sql-string-concat
	db.QueryContext(ctx, "SELECT * FROM users "+"WHERE id = $1", id)
	// ok: sec-sql-string-concat
	fmt.Println(fmt.Sprintf("id %s", id))
}

func shellCases(ctx context.Context, name string) {
	// ruleid: sec-shell-injection
	exec.Command("sh", "-c", "ls "+name)
	// ruleid: sec-shell-injection
	exec.CommandContext(ctx, "/bin/bash", "-c", fmt.Sprintf("grep %s log", name))
	// ok: sec-shell-injection
	exec.Command("sh", "-c", "ls -la")
	// ok: sec-shell-injection
	exec.Command("ls", name)
}

func tlsCases() {
	// ruleid: sec-tls-verify-off
	_ = &tls.Config{MinVersion: tls.VersionTLS12, InsecureSkipVerify: true}
	c := &tls.Config{}
	// ruleid: sec-tls-verify-off
	c.InsecureSkipVerify = true
	// ok: sec-tls-verify-off
	_ = &tls.Config{MinVersion: tls.VersionTLS12}
}

func hashCases(password string, body []byte) {
	// ruleid: sec-weak-hash-password
	md5.Sum([]byte(password))
	// ok: sec-weak-hash-password
	md5.Sum(body)
	// ok: sec-weak-hash-password
	sha256.Sum256([]byte(password))
}

func htmlCases(comment string) {
	// ruleid: sec-html-unescaped
	_ = template.HTML(comment)
	// ok: sec-html-unescaped
	_ = template.HTML("<b>fixed</b>")
}
